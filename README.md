# Serverless GraphQL Architecture with AWS RDS Integration

End-to-end Infrastructure-as-Code (AWS CDK in TypeScript), private containerized GraphQL server (ECS Fargate), serverless GraphQL resolvers (AWS Lambda), cost-optimized React SPA hosting (S3 + CloudFront), observability (CloudWatch), and automated CI/CD with rollback (GitHub Actions).

> Detailed architectural breakdown and operational runbook: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## System Architecture

```mermaid
flowchart TB
    User([End User / Browser]) -->|HTTPS| CF[Amazon CloudFront<br/>SSL/TLS + Caching]
    CF -->|Origin Access Control| S3[(Private S3 Bucket<br/>React SPA)]

    User -->|GraphQL Queries / Mutations| APIGW[API Gateway / AppSync]
    APIGW --> L_Q[Lambda: GraphqlQuery<br/>Private Subnet + Live Alias]
    APIGW --> L_M[Lambda: GraphqlMutation<br/>Private Subnet + Live Alias]
    APIGW --> L_S[Lambda: GraphqlSubscription<br/>Private Subnet + Live Alias]

    L_Q & L_M & L_S -->|Internal HTTP :80| ALB[Internal Application Load Balancer<br/>Private Subnet]
    ALB -->|Port :4000| ECS[ECS Fargate Cluster<br/>Private GraphQL Server<br/>Auto Scaling: 1-4 Tasks]

    L_Q & L_M & L_S & ECS -->|TCP :5432<br/>SG Restricted| RDS[(RDS PostgreSQL<br/>Private Isolated Subnets<br/>Encrypted at Rest)]
    L_Q & L_M & L_S & ECS -.->|Fetch Credentials| SM[AWS Secrets Manager<br/>bitcot/graphql/rds-credentials]

    L_Q & L_M & L_S & ECS & RDS -.->|Logs & Metrics| CW[Amazon CloudWatch<br/>Logs + Alarms]
    CW -->|Threshold Breach| SNS[SNS Alert Topic]

    GHA[GitHub Actions CI/CD<br/>OIDC Role] -->|Build, Test & Synth| CDK[AWS CDK Stacks]
    CDK -->|Provision / Auto-Rollback| CFN[AWS CloudFormation]
```

## Repository Structure

```text
├── .github/workflows/
│   ├── ci.yml                     # Automated CI: builds apps, Docker image, Jest CDK tests & cdk synth
│   └── cdk.yml                    # CD & Rollback: OIDC AWS deployment + manual rollback dispatch
├── deploy/cdk/
│   ├── bin/cdk.ts                 # CDK application entrypoint wiring all 4 stacks
│   ├── lib/
│   │   ├── network-rds-stack.ts   # 2-AZ VPC, Private Subnets, Security Groups, Secrets Manager & RDS
│   │   ├── backend-stack.ts       # TypeScript Lambda resolvers, Private ECS Fargate, Internal ALB & Auto Scaling
│   │   ├── frontend-stack.ts      # Private S3 bucket (OAC) + CloudFront HTTPS distribution
│   │   └── monitoring-stack.ts    # CloudWatch Alarms (Lambda, ECS, RDS) & SNS alert topic
│   └── test/cdk.test.ts           # Jest CDK Assertions verifying encryption, private subnets & alarms
├── docs/
│   └── ARCHITECTURE.md            # Mermaid architecture diagram, security boundaries & rollback runbook
├── frontend/                      # Static React SPA bundle for S3 + CloudFront
└── graphql-server/                # Node.js TypeScript GraphQL server + multi-stage Alpine Dockerfile
```

## 1. How to Deploy and Test

### Local Validation & Offline Testing
All infrastructure rules, security group bindings, encryption flags, and CloudWatch alarms are verified via Jest CDK assertions and offline CloudFormation synthesis:

```bash
# 1. Run Jest infrastructure unit tests & synthesize CloudFormation templates
cd deploy/cdk
npm ci
npm run build
npm test
npx cdk synth

# 2. Build and verify the private GraphQL server
cd ../../graphql-server
npm ci
npm run build
docker build -t bitcot-graphql-server:latest .

# 3. Build the React frontend bundle
cd ../frontend
npm run build
```

### Deploying to an AWS Account
1. Configure an AWS IAM OIDC Identity Provider for GitHub Actions and set the repository variable `AWS_ROLE_ARN`.
2. Bootstrap and deploy all stacks:
   ```bash
   cd deploy/cdk
   npx cdk bootstrap
   npx cdk deploy --all --require-approval never
   ```
3. Sync `frontend/dist/` to the S3 bucket created by `BitcotFrontendStack` and invalidate the CloudFront cache.

## 2. IAM Policies & Security Configurations
* **Least-Privilege IAM Execution Roles:**
  * `GraphqlLambdaExecutionRole` uses `AWSLambdaVPCAccessExecutionRole` and is granted read-only access (`secretsmanager:GetSecretValue`) strictly to `bitcot/graphql/rds-credentials`.
  * `GraphqlEcsTaskRole` is scoped strictly to read `bitcot/graphql/rds-credentials` for runtime injection.
* **Secrets Management:** Database credentials are auto-generated in AWS Secrets Manager (`bitcot/graphql/rds-credentials`)—no secrets are stored in code or environment files.
* **Network Isolation:** RDS PostgreSQL resides in `PRIVATE_ISOLATED` subnets (`PubliclyAccessible: false`), and ECS Fargate runs in `PRIVATE_WITH_EGRESS` subnets (`assignPublicIp: false`) behind an internal ALB (`internetFacing: false`).
* **Frontend Edge Security:** S3 blocks all public access (`BlockPublicAccess.BLOCK_ALL`) and serves assets exclusively through CloudFront Origin Access Control (OAC) with forced HTTPS redirection (`REDIRECT_TO_HTTPS`).

## 3. CI/CD Pipeline & Rollback Strategy
* **Continuous Integration (`.github/workflows/ci.yml`):** Triggers on every push and pull request to build `frontend`, compile `graphql-server`, build the multi-stage Docker image, run Jest CDK assertions (`npm test`), and verify CloudFormation template synthesis (`npx cdk synth`).
* **Continuous Deployment (`.github/workflows/cdk.yml`):** Authenticates via GitHub OIDC (`id-token: write`) and deploys `BitcotNetworkRdsStack`, `BitcotBackendStack`, `BitcotFrontendStack`, and `BitcotMonitoringStack`.
* **Automated & Manual Rollback:**
  * **CloudFormation Automatic Rollback:** Any resource creation or update failure automatically reverts the stack to its previous stable state.
  * **ECS Deployment Circuit Breaker:** `circuitBreaker: { rollback: true }` automatically rolls back failed Fargate deployments if `/health` checks fail.
  * **Lambda Versioning & Manual Dispatch:** Lambda resolvers publish immutable versions behind a `live` alias, and `.github/workflows/cdk.yml` provides a `workflow_dispatch` `rollback` input for emergency reversion.

## 4. Database Setup & Security Best Practices
* **Engine & Encryption:** PostgreSQL 16 (`db.t3.micro`) with KMS storage encryption enabled (`StorageEncrypted: true`) and 7-day automated backups.
* **Strict Ingress Control:** Port `5432` on `RdsPostgresSg` allows traffic solely from `LambdaSg` and `EcsFargateSg`.
* **Connection & Storage Protection:** Reserved concurrency (`10`) on Lambda functions helps prevent connection exhaustion on RDS, while `maxAllocatedStorage: 100` enables automatic storage scaling.

## 5. Monitoring & Scaling Strategy
* **CloudWatch Observability (`BitcotMonitoringStack`):**
  * 14-day CloudWatch Log retention across all Lambda functions and ECS Fargate containers (`ContainerInsights.ENABLED`).
  * **4 CloudWatch Alarms** wired to an SNS alert topic (`DevOpsAlertsTopic`):
    1. `QueryLambdaErrorAlarm` (Errors `>= 1` within 1 minute)
    2. `QueryLambdaLatencyAlarm` (P99 Duration `> 3000ms`)
    3. `EcsHighCpuAlarm` (CPU Utilization `> 85%`)
    4. `RdsHighConnectionsAlarm` (DatabaseConnections `> 50`)
* **Auto Scaling:** ECS Fargate scales horizontally between `1` and `4` tasks using a 70% CPU Target Tracking policy.