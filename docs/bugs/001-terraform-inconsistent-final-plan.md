# Bug 001: `terraform apply` stopped halfway with "Provider produced inconsistent final plan"

| | |
|---|---|
| Date | 13 Dec 2026 |
| Found during | First deploy of PR 3 (Cognito sign-in + FastAPI API), branch `pr3-auth-api` |
| Severity | Deploy blocked; the API was down until fixed. No data was lost and nothing was exposed. |
| Status | Understood; fixed by re-running `terraform apply` |

## What happened

`terraform apply` created about half of the new resources, then stopped with:

```
Error: Provider produced inconsistent final plan

When expanding the plan for aws_lambda_function.api to include new values
learned so far during apply, provider "registry.terraform.io/hashicorp/aws"
produced an invalid new value for .environment: block count changed from 0 to 1.

This is a bug in the provider, which should be reported in the provider's own
issue tracker.
```

## State it left behind

Terraform applies changes in dependency order and does not roll back, so AWS
was left half-updated:

| Applied | Not applied |
|---|---|
| Cognito user pool and web client | API Lambda update: it still ran the old hello-world code |
| JWT authorizer, IAM policies | The new routes (`/health`, `/docs`, `/openapi.json`, `$default`) |
| New worker code | |
| Old `GET /hello` route deleted | |

Result: the API had no working routes. The worker and the stored data were fine.

## Root cause

Before this PR the API Lambda had **no** `environment` block. PR 3 added one
in the same apply that also **created** the Cognito user pool:

```hcl
environment {
  variables = {
    PHOTOS_BUCKET = aws_s3_bucket.photos.bucket       # known: bucket exists
    TABLE_NAME    = aws_dynamodb_table.main.name      # known: table exists
    USER_POOL_ID  = aws_cognito_user_pool.main.id     # UNKNOWN: pool not created yet
  }
}
```

1. **Plan time:** the pool did not exist yet, so its id was "known after apply".
   When the AWS provider adds an `environment` block to an *existing* function
   and one of its values is unknown, it records the planned block
   inconsistently (as 0 blocks).
2. **Apply time:** Cognito was created and returned its id. Terraform then asked
   the provider to fill that value into the plan, and the provider now
   produced 1 `environment` block.
3. **Safety check:** Terraform refuses to apply anything that differs from the
   plan you approved, even when the difference is harmless, so it stopped.

This is a known class of bug in the AWS provider: a nested block that is
added to an existing resource while it holds an unknown value. Our
configuration was valid, and `terraform validate` and `plan` both passed. It
only shows up during an apply that creates the referenced resource and adds
the block at the same time.

## Fix

Run `terraform apply` again. The pool now exists, so its id is known at plan
time and the provider plans the block consistently:

```
+ environment {
    + "USER_POOL_ID" = "eu-north-1_BGWZ744zn"
```

Then verify the whole deployed system:

```bash
python scripts/smoke_test_api.py
```

No code change was needed. The configuration was correct; only the order in
which values became known triggered the provider bug.

## When it can happen again, and how to avoid it

It needs both of these in one apply:

- an existing Lambda gains a **new** `environment` block (or another nested block), and
- a value in that block comes from a resource **being created in the same apply**.

It does not happen on a fresh deploy: there the function is created, not
updated, so there is no "0 blocks before" to conflict with.

To avoid it, create the new resource first, then everything else:

```bash
terraform apply -target=aws_cognito_user_pool.main   # 1. the new resource
terraform apply                                       # 2. the rest
```

If it happens anyway, re-running `terraform apply` is safe: Terraform only
does what is still missing.

## What I learned

- `terraform apply` is not atomic. A failure halfway leaves real
  infrastructure half-changed, so always re-plan after an error to see what
  is left, as was done here.
- "Known after apply" values are where plan and apply can disagree.
  Configuration that validates and plans cleanly can still fail at apply time.
- The smoke test script exists for exactly this: after any deploy, it shows
  in about 10 seconds whether the system really works end to end.
