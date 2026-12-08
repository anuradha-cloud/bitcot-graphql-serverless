#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import { NetworkRdsStack } from '../lib/network-rds-stack';
import { BackendStack } from '../lib/backend-stack';
import { FrontendStack } from '../lib/frontend-stack';
import { MonitoringStack } from '../lib/monitoring-stack';

const app = new cdk.App();
const env = { account: '123456789012', region: 'us-east-1' };

const networkRds = new NetworkRdsStack(app, 'BitcotNetworkRdsStack', { env });

const backend = new BackendStack(app, 'BitcotBackendStack', {
  env,
  vpc: networkRds.vpc,
  dbSecret: networkRds.dbSecret,
  lambdaSecurityGroup: networkRds.lambdaSecurityGroup,
  ecsSecurityGroup: networkRds.ecsSecurityGroup,
});

const frontend = new FrontendStack(app, 'BitcotFrontendStack', { env });

new MonitoringStack(app, 'BitcotMonitoringStack', {
  env,
  queryFn: backend.queryFn,
  mutationFn: backend.mutationFn,
  fargateService: backend.fargateService,
  dbInstance: networkRds.dbInstance,
});