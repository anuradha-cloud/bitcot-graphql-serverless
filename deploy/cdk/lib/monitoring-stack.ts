import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as rds from 'aws-cdk-lib/aws-rds';

export interface MonitoringStackProps extends cdk.StackProps {
  queryFn: lambda.Function;
  mutationFn: lambda.Function;
  fargateService: ecs.FargateService;
  dbInstance: rds.DatabaseInstance;
}

export class MonitoringStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: MonitoringStackProps) {
    super(scope, id, props);

    const alertTopic = new sns.Topic(this, 'DevOpsAlertsTopic', {
      displayName: 'Bitcot GraphQL Serverless Alerts',
    });
    const snsAction = new cwActions.SnsAction(alertTopic);

    const lambdaErrorAlarm = new cloudwatch.Alarm(this, 'QueryLambdaErrorAlarm', {
      metric: props.queryFn.metricErrors({ period: cdk.Duration.minutes(1) }),
      threshold: 1,
      evaluationPeriods: 1,
      alarmDescription: 'Alert when GraphQL Query Lambda throws errors',
    });
    lambdaErrorAlarm.addAlarmAction(snsAction);

    const lambdaLatencyAlarm = new cloudwatch.Alarm(this, 'QueryLambdaLatencyAlarm', {
      metric: props.queryFn.metricDuration({ statistic: 'p99', period: cdk.Duration.minutes(5) }),
      threshold: 3000,
      evaluationPeriods: 2,
      alarmDescription: 'Alert when Lambda P99 latency exceeds 3s',
    });
    lambdaLatencyAlarm.addAlarmAction(snsAction);

    const ecsCpuAlarm = new cloudwatch.Alarm(this, 'EcsHighCpuAlarm', {
      metric: props.fargateService.metricCpuUtilization({ period: cdk.Duration.minutes(5) }),
      threshold: 85,
      evaluationPeriods: 2,
      alarmDescription: 'Alert when Fargate GraphQL CPU exceeds 85%',
    });
    ecsCpuAlarm.addAlarmAction(snsAction);

    const rdsConnectionsAlarm = new cloudwatch.Alarm(this, 'RdsHighConnectionsAlarm', {
      metric: props.dbInstance.metricDatabaseConnections({ period: cdk.Duration.minutes(5) }),
      threshold: 50,
      evaluationPeriods: 2,
      alarmDescription: 'Alert when RDS PostgreSQL connections exceed 50',
    });
    rdsConnectionsAlarm.addAlarmAction(snsAction);
  }
}