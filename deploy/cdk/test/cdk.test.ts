import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { NetworkRdsStack } from '../lib/network-rds-stack';
import { BackendStack } from '../lib/backend-stack';
import { FrontendStack } from '../lib/frontend-stack';
import { MonitoringStack } from '../lib/monitoring-stack';

test('Verifies Private Encrypted RDS, Secrets Manager, ECS Fargate, CloudFront & Alarms', () => {
  const app = new cdk.App();
  const networkRds = new NetworkRdsStack(app, 'TestNetworkRds');
  const backend = new BackendStack(app, 'TestBackend', {
    vpc: networkRds.vpc,
    dbSecret: networkRds.dbSecret,
    lambdaSecurityGroup: networkRds.lambdaSecurityGroup,
    ecsSecurityGroup: networkRds.ecsSecurityGroup,
  });
  const frontend = new FrontendStack(app, 'TestFrontend');
  const monitoring = new MonitoringStack(app, 'TestMonitoring', {
    queryFn: backend.queryFn,
    mutationFn: backend.mutationFn,
    fargateService: backend.fargateService,
    dbInstance: networkRds.dbInstance,
  });

  const rdsTemplate = Template.fromStack(networkRds);
  rdsTemplate.hasResourceProperties('AWS::RDS::DBInstance', {
    PubliclyAccessible: false,
    StorageEncrypted: true,
  });
  rdsTemplate.resourceCountIs('AWS::SecretsManager::Secret', 1);

  const backendTemplate = Template.fromStack(backend);
  backendTemplate.resourceCountIs('AWS::ECS::Service', 1);
  backendTemplate.resourceCountIs('AWS::ApplicationAutoScaling::ScalingPolicy', 1);

  const frontendTemplate = Template.fromStack(frontend);
  frontendTemplate.resourceCountIs('AWS::CloudFront::Distribution', 1);

  const monitoringTemplate = Template.fromStack(monitoring);
  monitoringTemplate.resourceCountIs('AWS::CloudWatch::Alarm', 4);
});