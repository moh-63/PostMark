# Bug 008: the deploy could not log in to AWS (GitHub Environment changed the OIDC subject)

| | |
|---|---|
| Date | 20 Dec 2026 |
| Found during | The first deploy runs that actually started (after the bug 007 fix) |
| Severity | High for CI/CD: every deploy stopped at the AWS login, so nothing reached production. Nothing in AWS was affected. |
| Status | Fixed and verified by the first complete automatic deploy |

## What happened

With bug 007 fixed, the Deploy workflow finally started. All four checks
passed, then the deploy job failed at its first AWS step:

```
Run aws-actions/configure-aws-credentials@v6
Could not assume role with OIDC: Not authorized to perform sts:AssumeRoleWithWebIdentity
```

It was the same message as bug 006, but this time for the deploy role, while the
plan role (fixed in bug 006) kept working on pull requests.

## Root cause

CloudTrail recorded the subject (`sub`) of the rejected login next to the one
the deploy role trusts:

```
GitHub sent:        repo:moh-63@133578206/PostMark@1400067581:environment:production
deploy role trusts: repo:moh-63@133578206/PostMark@1400067581:ref:refs/heads/main
```

The deploy job had this line, added in PR 5 to show deployments on GitHub:

```yaml
    environment: production
```

When a job uses a **GitHub Environment**, GitHub puts the environment's name
in the OIDC subject **instead of** the branch. The subject no longer said
`ref:refs/heads/main`, so the exact-match trust policy refused it.

### Why it was not caught earlier

- Bug 007 stopped every deploy run before any job started, so the deploy
  job's login had never been tried.
- The bug 006 fix was proven on the plan role (pull requests), which has no
  environment. The deploy role could only be proven by a deploy.
- Nothing can produce a real GitHub OIDC token outside a real workflow run.

## Fix

The deploy job no longer uses an environment (`.github/workflows/deploy.yml`).
GitHub's subject is `...:ref:refs/heads/main` again, which the deploy role
already trusted. No AWS change was needed.

### Why this option

| Option | Who guarantees "only main can deploy" |
|---|---|
| Remove `environment:` (chosen) | AWS: the trust policy names the branch |
| Trust `...:environment:production` | GitHub: only if the environment is also restricted to `main` in the repository settings |

With an environment in the subject, the branch is no longer part of what AWS
checks, so safety would depend on a second setting in GitHub that is easy to
forget. Environments are worth it for features such as manual approval before
each deploy. If that is ever wanted, switch the trust to the environment
subject **and** restrict the environment to `main`.

Also fixed: the screenshot upload step now runs only when the browser test
produced screenshots, so a failed deploy no longer adds a misleading "No files
were found" warning.

## Verification

The first deploy after the fix (PR #15) was green end to end, the first
complete automatic deploy of the project:

| Step | Result | Time |
|---|---|---|
| Log in to AWS (deploy role, OIDC) | success | 1 s |
| Build Lambda packages (Linux arm64) | success | 12 s |
| `terraform apply` | success | 36 s |
| Deploy website | success | 25 s |
| API smoke test | success | 26 s |
| Browser end-to-end test (26 checks) | success | 45 s |

The live site then served the change merged just before it (light Court
Green, `color-scheme: light`), proving that merges now reach production.

## What I learned

- OIDC trust policies match the subject exactly, so everything that can
  change the subject matters: the repository's numeric ids (bug 006), the
  event type, and whether the job uses an environment (this bug).
- Fixing a role on one path (pull requests) does not prove the other role on
  another path (deploys). Each role has to be proven by its own real run.
- When two bugs are chained (007 hid this one), fixing the first reveals the
  next. Keep checking the run after each fix until it is green end to end.
