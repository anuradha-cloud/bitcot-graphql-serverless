# System Architecture & Operational Runbook

## 1. End-to-End Architecture Diagram

```mermaid
flowchart TB
    User(["End User / Browser"]) -->|HTTPS| CF["Amazon CloudFront<br/>SSL/TLS + Caching"]
    CF -->|Origin Access Control| S3[("Private S3 Bucket<br/>React SPA")]

    User -->|GraphQL Queries and Mutations| APIGW["API Gateway / AppSync"]
    APIGW --> L_Q["Lambda: GraphqlQuery<br/>Private Subnet + Live Alias"]
    APIGW --> L_M["Lambda: GraphqlMutation<br/>Private Subnet + Live Alias"]
    APIGW --> L_S["Lambda: GraphqlSubscription<br/>Private Subnet + Live Alias"]

    L_Q -->|Internal HTTP :80| ALB["Internal Application Load Balancer<br/>Private Subnet"]
    L_M -->|Internal HTTP :80| ALB
    L_S -->|Internal HTTP :80| ALB
    ALB -->|Port :4000| ECS["ECS Fargate Cluster<br/>Private GraphQL Server<br/>Auto Scaling: 1-4 Tasks"]

    L_Q -->|TCP :5432 SG Restricted| RDS[("RDS PostgreSQL<br/>Private Isolated Subnets<br/>Encrypted at Rest")]
    L_M -->|TCP :5432 SG Restricted| RDS
    L_S -->|TCP :5432 SG Restricted| RDS
    ECS -->|TCP :5432 SG Restricted| RDS

    L_Q -.->|Fetch Credentials| SM["AWS Secrets Manager<br/>rds-credentials"]
    L_M -.->|Fetch Credentials| SM
    L_S -.->|Fetch Credentials| SM
    ECS -.->|Fetch Credentials| SM

    L_Q -.->|Logs and Metrics| CW["Amazon CloudWatch<br/>Logs + Alarms"]
    ECS -.->|Logs and Metrics| CW
    RDS -.->|Logs and Metrics| CW
    CW -->|Threshold Breach| SNS["SNS Alert Topic"]

    GHA["GitHub Actions CI/CD<br/>OIDC Role"] -->|Build, Test and Synth| CDK["AWS CDK Stacks"]
    CDK -->|Provision / Auto-Rollback| CFN["AWS CloudFormation"]
```
## 2. Network & Security Isolation
* **VPC Topology (2 Availability Zones):**
  * **Public Subnets (`10.0.0.0/24`, `10.0.1.0/24`):** Hosts the NAT Gateway for outbound package and AWS API access from private workloads.
  * **Private App Subnets (`10.0.2.0/24`, `10.0.3.0/24`):** Hosts the TypeScript Lambda resolvers, Internal ALB, and ECS Fargate tasks (`assignPublicIp: false`).
  * **Private Isolated Subnets (`10.0.4.0/24`, `10.0.5.0/24`):** Hosts the RDS PostgreSQL instance with no route to an Internet Gateway.
* **Security Group Chaining:**
  * `RdsPostgresSg` accepts inbound TCP `5432` exclusively from `LambdaSg` and `EcsFargateSg`.
  * `InternalGraphqlAlb` is internal-only (`internetFacing: false`) and forwards traffic to ECS Fargate port `4000` only after `/health` checks pass.

## 3. IAM Least-Privilege & Secrets Management
* **No Hardcoded Secrets:** Database credentials are generated and stored in AWS Secrets Manager (`bitcot/graphql/rds-credentials`).
* **Scoped IAM Roles:**
  * `GraphqlLambdaExecutionRole`: Attached `AWSLambdaVPCAccessExecutionRole` plus read-only `secretsmanager:GetSecretValue` scoped strictly to `bitcot/graphql/rds-credentials`.
  * `GraphqlEcsTaskRole`: Granted read-only `secretsmanager:GetSecretValue` on `bitcot/graphql/rds-credentials` to inject `DB_CREDENTIALS` securely into the container runtime.
* **GitHub OIDC Authentication:** `.github/workflows/cdk.yml` uses `aws-actions/configure-aws-credentials@v4` with short-lived OIDC tokens (`id-token: write`) instead of static `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` secrets.

## 4. Scaling & Rollback Runbook
* **Auto Scaling:**
  * **ECS Fargate:** Target tracking scaling policy (`70%` CPU utilization, `minCapacity: 1`, `maxCapacity: 4`, 60s cooldown).
  * **AWS Lambda:** Reserved concurrency set to `10` per function to help protect RDS PostgreSQL connection pools.
  * **Amazon RDS:** Storage autoscaling enabled from `20 GB` up to `100 GB`.
* **Automated & Manual Rollback:**
  1. **CloudFormation Stack Rollback:** `npx cdk deploy` automatically rolls back stack resources if provisioning or health validation fails.
  2. **ECS Deployment Circuit Breaker:** Enabled (`circuitBreaker: { rollback: true }`) to revert unhealthy container deployments automatically.
  3. **Lambda Alias Versioning:** Each resolver publishes an immutable version behind a `live` alias for instant traffic shifting.
  4. **Emergency Workflow Dispatch:** Trigger `.github/workflows/cdk.yml` with `action: rollback` in GitHub Actions to force a clean redeployment of the previous stable task definition.