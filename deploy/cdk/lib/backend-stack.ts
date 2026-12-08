import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as logs from 'aws-cdk-lib/aws-logs';

export interface BackendStackProps extends cdk.StackProps {
  vpc: ec2.Vpc;
  dbSecret: secretsmanager.Secret;
  lambdaSecurityGroup: ec2.SecurityGroup;
  ecsSecurityGroup: ec2.SecurityGroup;
}

export class BackendStack extends cdk.Stack {
  public readonly queryFn: lambda.Function;
  public readonly mutationFn: lambda.Function;
  public readonly subscriptionFn: lambda.Function;
  public readonly fargateService: ecs.FargateService;
  public readonly internalAlb: elbv2.ApplicationLoadBalancer;

  constructor(scope: Construct, id: string, props: BackendStackProps) {
    super(scope, id, props);

    // Least-Privilege IAM Role for Lambda Resolvers
    const lambdaRole = new iam.Role(this, 'GraphqlLambdaExecutionRole', {
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaVPCAccessExecutionRole'),
      ],
    });
    props.dbSecret.grantRead(lambdaRole);

    // Helper to create Lambda + Live Alias (supports safe traffic shifting & rollback)
    const createResolver = (name: string) => {
      const logGroup = new logs.LogGroup(this, `${name}LogGroup`, {
        retention: logs.RetentionDays.TWO_WEEKS,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      });

      const fn = new lambda.Function(this, `${name}Function`, {
        runtime: lambda.Runtime.NODEJS_20_X,
        handler: 'index.handler',
        code: lambda.Code.fromInline(`
          exports.handler = async (event) => {
            console.log("${name} invoked", JSON.stringify(event));
            return { statusCode: 200, body: JSON.stringify({ operation: "${name}", status: "OK" }) };
          };
        `),
        role: lambdaRole,
        vpc: props.vpc,
        vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
        securityGroups: [props.lambdaSecurityGroup],
        reservedConcurrentExecutions: 10,
        timeout: cdk.Duration.seconds(15),
        logGroup,
        environment: {
          DB_SECRET_ARN: props.dbSecret.secretArn,
          NODE_OPTIONS: '--enable-source-maps',
        },
      });

      const version = fn.currentVersion;
      new lambda.Alias(this, `${name}LiveAlias`, {
        aliasName: 'live',
        version,
      });

      return fn;
    };

    this.queryFn = createResolver('GraphqlQuery');
    this.mutationFn = createResolver('GraphqlMutation');
    this.subscriptionFn = createResolver('GraphqlSubscription');

    // Private ECS Fargate Cluster & Task Definition
    const cluster = new ecs.Cluster(this, 'GraphqlEcsCluster', {
      vpc: props.vpc,
      containerInsightsV2: ecs.ContainerInsights.ENABLED,
    });

    const taskRole = new iam.Role(this, 'GraphqlEcsTaskRole', {
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
    });
    props.dbSecret.grantRead(taskRole);

    const taskDef = new ecs.FargateTaskDefinition(this, 'GraphqlServerTaskDef', {
      cpu: 512,
      memoryLimitMiB: 1024,
      taskRole,
    });

    taskDef.addContainer('GraphqlServerContainer', {
      image: ecs.ContainerImage.fromRegistry('node:20-alpine'),
      command: ['node', '-e', 'require("http").createServer((_,r)=>r.end("OK")).listen(4000)'],
      portMappings: [{ containerPort: 4000 }],
      secrets: {
        DB_CREDENTIALS: ecs.Secret.fromSecretsManager(props.dbSecret),
      },
      logging: ecs.LogDrivers.awsLogs({
        streamPrefix: 'graphql-fargate',
        logRetention: logs.RetentionDays.TWO_WEEKS,
      }),
    });

    // Dedicated Security Group in BackendStack prevents cross-stack cyclic dependency
    const serviceSg = new ec2.SecurityGroup(this, 'FargateServiceInternalSg', {
      vpc: props.vpc,
      description: 'Internal ALB to ECS Fargate traffic',
      allowAllOutbound: true,
    });

    // Private Fargate Service with Deployment Circuit Breaker (Automated Rollback)
    this.fargateService = new ecs.FargateService(this, 'PrivateGraphqlFargateService', {
      cluster,
      taskDefinition: taskDef,
      desiredCount: 1,
      assignPublicIp: false,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      securityGroups: [serviceSg],
      circuitBreaker: { rollback: true },
    });

    // Internal ALB routing private traffic to Fargate GraphQL Server
    const albSg = new ec2.SecurityGroup(this, 'InternalAlbSg', {
      vpc: props.vpc,
      description: 'Internal ALB Security Group',
      allowAllOutbound: true,
    });

    this.internalAlb = new elbv2.ApplicationLoadBalancer(this, 'InternalGraphqlAlb', {
      vpc: props.vpc,
      internetFacing: false,
      securityGroup: albSg,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
    });

    const listener = this.internalAlb.addListener('HttpListener', { port: 80, open: false });
    listener.addTargets('GraphqlFargateTarget', {
      port: 4000,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targets: [this.fargateService],
      healthCheck: { path: '/health', healthyHttpCodes: '200' },
    });

    // ECS Auto Scaling Policy (CPU Target Tracking 70%)
    const scaling = this.fargateService.autoScaleTaskCount({ minCapacity: 1, maxCapacity: 4 });
    scaling.scaleOnCpuUtilization('CpuScalingPolicy', {
      targetUtilizationPercent: 70,
      scaleInCooldown: cdk.Duration.seconds(60),
      scaleOutCooldown: cdk.Duration.seconds(60),
    });
  }
}