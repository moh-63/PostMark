# Infrastructure (Terraform)

All AWS resources for PostMark. Files are split by area:

| File | What it holds |
|---|---|
| `versions.tf` | Terraform and provider versions, S3 state backend |
| `providers.tf` | AWS provider, default tags, the `local.name` prefix |
| `variables.tf` | `env`, `region`, `aws_profile` |
| `storage.tf` | Photos bucket (private) |
| `api.tf` | API Lambda (FastAPI, arm64), HTTP API Gateway with JWT authorizer, CORS and throttling |
| `auth.tf` | Cognito user pool and web client |
| `database.tf` | DynamoDB table (on-demand, TTL for quota counters) |
| `worker.tf` | S3 → SQS (+ DLQ) → worker Lambda, artifacts bucket for its zip |
| `cdn.tf` | Private site bucket, CloudFront with Origin Access Control and security headers (CSP, HSTS) |
| `github.tf` | GitHub OIDC provider, deploy role (main only) and read-only plan role |
| `monitoring.tf` | SNS alert topic, CloudWatch alarms, monthly budget |
| `outputs.tf` | API URL, bucket and table names, Cognito ids, site URL |
| `bootstrap/` | One-time: the bucket that stores the state itself |

## First-time setup (once per AWS account)

```bash
# 1. Create the state bucket (this small root keeps its own local state).
cd infra/bootstrap
terraform init
terraform apply            # note the state_bucket output

# 2. Point the main config at it.
cd ..
cp backend.hcl.example backend.hcl    # then paste the bucket name in

# 3. Move the existing local state into S3 (only if you applied before
#    the backend existed). Answer "yes" to copy the state.
terraform init -backend-config=backend.hcl -migrate-state
# After a successful migration, the local terraform.tfstate* files can be deleted.
```

## Every deploy

Merging to `main` deploys automatically (`.github/workflows/deploy.yml`). By hand,
only in an emergency:

```bash
scripts/build.sh                  # from the repo root: code + Linux arm64 wheels into build/
cd infra
terraform plan
terraform apply
```

## Tear down

```bash
cd infra && terraform destroy
```

The state bucket in `bootstrap/` has `prevent_destroy` so it is not deleted by
accident. To remove it too, delete that lifecycle block, then
`terraform destroy` in `bootstrap/`.

## Troubleshooting

- **"Provider produced inconsistent final plan … block count changed from 0 to 1"**
  happens when an existing resource gains a nested block (such as a Lambda's
  `environment`) whose value comes from a resource created in the same apply.
  Run `terraform apply` again. Details: [docs/bugs/001](../docs/bugs/001-terraform-inconsistent-final-plan.md).
- After any failed apply, run `terraform plan` to see what is still missing:
  applies are not atomic and do not roll back.
