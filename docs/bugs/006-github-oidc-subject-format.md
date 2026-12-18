# Bug 006: GitHub Actions could not log in to AWS (OIDC subject format)

| | |
|---|---|
| Date | 18 Dec 2026 |
| Found during | The first pull request on GitHub (PR 6, `pr5-cicd`): the check "Terraform plan (read-only)" failed |
| Severity | High for CI/CD: every AWS step in GitHub Actions would fail, including the first automatic deploy. Nothing in AWS was affected, and nothing was exposed. |
| Status | Fixed; trust policies applied to AWS |

## What happened

On the first pull request, four checks passed and the fifth failed at the step
that gets AWS credentials:

```
Run aws-actions/configure-aws-credentials@v6
Could not assume role with OIDC: Not authorized to perform sts:AssumeRoleWithWebIdentity
```

## Background: how GitHub logs in to AWS

There are no AWS keys in GitHub. For each workflow run, GitHub signs a
short-lived token (OIDC) that states which repository and branch or event it
comes from, in a claim called `sub` ("subject"). AWS checks GitHub's signature,
then compares the claims with the role's trust policy. Only if they match does
it hand out temporary credentials.

The trust policies in `infra/github.tf` compared `sub` exactly:

```
plan role:   repo:moh-63/PostMark:pull_request
deploy role: repo:moh-63/PostMark:ref:refs/heads/main
```

## Root cause

CloudTrail records every rejected login with the identity that was presented.
It showed the `sub` that GitHub actually sent:

```
repo:moh-63@133578206/PostMark@1400067581:pull_request
```

GitHub's subject claim for this repository includes the **permanent numeric
ids** of the owner (`133578206`) and the repository (`1400067581`). The trust
policy expected the name-only form, so the strings never matched and every
login was refused. The deploy role had the same mismatch, so the first deploy
after merging would also have failed.

### Why it was not caught earlier

- `terraform validate` and `plan` check that the policy is well-formed, not
  that it matches tokens GitHub will send.
- There is no way to get a real GitHub OIDC token outside GitHub Actions, so
  the roles could only be tested by a real workflow run. That was the first
  pull request.

## Fix

The trust policies now expect the exact id-based subject
(`infra/github.tf`):

```hcl
github_sub = format("repo:%s@%s/%s@%s", owner, var.github_owner_id, name, var.github_repository_id)

deploy role: "${local.github_sub}:ref:refs/heads/main"
plan role:   "${local.github_sub}:pull_request"
```

- **CI passes the ids** from GitHub's own context
  (`github.repository_owner_id`, `github.repository_id`), so no new GitHub
  settings are needed.
- **Locally** they are in `infra/terraform.tfvars`; `infra/example.tfvars`
  shows where to find them (`https://api.github.com/repos/OWNER/NAME`).
- The ids were checked against the GitHub API before applying.

### Why this is more secure, not less

A name-only condition trusts whoever controls the name `moh-63/PostMark`. If
the repository were deleted or renamed, someone could create a new repository
with the same name and inherit the AWS access. Numeric ids are never reused,
so a recreated repository has a different id and gets nothing. The fix keeps
exact matching (`StringEquals`, no wildcards), and now matches on identities
that cannot be taken over.

## Verification

- `terraform plan` showed exactly two in-place changes, and the new subjects
  match the one in CloudTrail character for character.
- After applying, the pull request's checks were re-run with the fixed
  workflow: all 5 passed, including "Terraform plan (read-only)". GitHub
  logged in through the plan role and ran a real `terraform plan`.
- The deploy role uses the same subject format; it is proven by the first
  automatic deploy after merging PR 6.

## What I learned

- Authentication between two systems can only be proven end to end. A policy
  that looks right still has to be tested with a real token.
- When a login is refused, the audit log (CloudTrail) shows what was actually
  presented. Read it before changing anything; it turned a guess into a
  one-line diff.
- Identify things by ids that never change rather than by names that can be
  reused. GitHub's subject format is built on this idea, and the trust policy
  should be too.
