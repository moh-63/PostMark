# Bug 007: the first automatic deploy never started ("startup_failure")

| | |
|---|---|
| Date | Run on 18 Dec 2026, found 20 Dec 2026 |
| Found during | Checking the Deploy workflow after merging PR #6 (CI/CD) |
| Severity | High for CI/CD: nothing was deployed automatically. The live site stayed on the last manual deploy, which hid the problem. |
| Status | Fixed (PR #13); verified by the next deploy runs, which started and ran all checks |

## What happened

Merging PR #6 into `main` triggered the Deploy workflow for the first time. It
ended immediately with the status `startup_failure`: no job ran, no step ran,
and there was no log. The live site looked fine only because it still served
the version deployed by hand before CI/CD existed.

## Background: reusable workflows and permissions

`deploy.yml` does not repeat the checks. It **reuses** `ci.yml`:

```yaml
jobs:
  checks:
    uses: ./.github/workflows/ci.yml
```

Each workflow declares which permissions its `GITHUB_TOKEN` gets. `deploy.yml`
granted only `contents: read` at the top. One job inside `ci.yml`, the read-only
`terraform plan` for pull requests, asks for `id-token: write`, the permission
needed to request an OIDC token for logging in to AWS.

## Root cause

GitHub's rule: **a reused workflow may not request more permissions than its
caller grants.** GitHub checks this when the run is created, for every job in
the reused workflow, including jobs whose `if:` would skip them. The plan job
only runs on pull requests, so on a push to `main` it would have been skipped,
but its `id-token: write` request was still checked against the caller's
`contents: read` and refused. GitHub refused the whole run before starting it,
which is what `startup_failure` means.

### Why it was not caught earlier

- **actionlint** checks each workflow file's syntax and expressions, but not
  how permissions combine across a reusable-workflow call.
- **On pull requests,** `ci.yml` runs on its own (not called by `deploy.yml`),
  with its own permissions, so it passed every time.
- The combination only exists on a push to `main`, and PR #6 was the first.

## Fix

`deploy.yml` grants the reused checks what they may need, and passes the
repository's secrets on (reused workflows get none unless told to):

```yaml
  checks:
    uses: ./.github/workflows/ci.yml
    permissions:
      contents: read
      id-token: write
    secrets: inherit
```

This grants nothing new in practice: the plan job still runs only on pull
requests, and the only role it can use is the read-only plan role.

## Verification

The next two deploy runs (PRs #13 and #14) started normally, and all four
checks passed. They then stopped at the AWS login in the deploy job, which was
a separate problem (bug 008).

## What I learned

- A workflow that cannot start fails silently: no job, no log, nothing
  red in the pull request. Look at the Actions tab after the first run of any
  new workflow.
- Permissions in GitHub Actions are checked statically, across reused
  workflows, before anything runs. A job that "would be skipped anyway" still
  counts.
- A site that still works is not proof that the latest version was deployed.
  Check the deploy run itself.
