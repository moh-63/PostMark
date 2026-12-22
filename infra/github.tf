# GitHub Actions -> AWS with OIDC: no AWS keys stored in GitHub.
#
# GitHub signs a short-lived token for each workflow run that says which repo
# and branch it is. AWS trusts GitHub's signature and swaps the token for
# temporary credentials (1 hour), but only for the roles below and only for
# the repo and branches they name.
#
# Created only when var.github_repository is set ("owner/name"). CI sets it
# from github.repository; locally pass it once with -var or terraform.tfvars.

locals {
  github = var.github_repository != null ? 1 : 0

  # GitHub's OIDC "sub" claim names the repository with its permanent numeric
  # ids: repo:OWNER@OWNER_ID/NAME@REPO_ID:... (bug 006). The ids are never
  # reused, so a repository recreated later under the same name (after a
  # rename or delete) cannot get this repository's AWS access.
  github_sub = local.github == 1 ? format(
    "repo:%s@%s/%s@%s",
    split("/", var.github_repository)[0], var.github_owner_id,
    split("/", var.github_repository)[1], var.github_repository_id,
  ) : null
}

resource "aws_iam_openid_connect_provider" "github" {
  count          = local.github
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}

# --- Deploy role: main branch only ----------------------------------------------

resource "aws_iam_role" "github_deploy" {
  count = local.github
  name  = "${local.name}-github-deploy"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Federated = aws_iam_openid_connect_provider.github[0].arn }
      Action    = "sts:AssumeRoleWithWebIdentity"
      Condition = {
        StringEquals = {
          "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
          # Only workflow runs on main of this one repository. A pull request,
          # another branch or a fork can never deploy.
          "token.actions.githubusercontent.com:sub" = "${local.github_sub}:ref:refs/heads/main"
        }
      }
    }]
  })
}

# Terraform creates and changes most kinds of resources in this project, so
# the deploy role is broad: PowerUserAccess (everything except IAM and account
# management) plus IAM limited to this project's own roles and policies.
# Trade-off, in the README: a narrower per-service policy is possible but
# brittle; the real guard is that only reviewed code on main can assume it.
resource "aws_iam_role_policy_attachment" "github_deploy_power" {
  count      = local.github
  role       = aws_iam_role.github_deploy[0].name
  policy_arn = "arn:aws:iam::aws:policy/PowerUserAccess"
}

resource "aws_iam_role_policy" "github_deploy_iam" {
  count = local.github
  role  = aws_iam_role.github_deploy[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "ProjectRolesOnly"
        Effect = "Allow"
        Action = [
          "iam:GetRole", "iam:CreateRole", "iam:DeleteRole", "iam:UpdateRole",
          "iam:UpdateAssumeRolePolicy", "iam:TagRole", "iam:UntagRole", "iam:ListRoleTags",
          "iam:PassRole", "iam:ListRolePolicies", "iam:ListAttachedRolePolicies",
          "iam:GetRolePolicy", "iam:PutRolePolicy", "iam:DeleteRolePolicy",
          "iam:AttachRolePolicy", "iam:DetachRolePolicy", "iam:ListInstanceProfilesForRole",
        ]
        Resource = "arn:aws:iam::*:role/postmark-*"
      },
      {
        Sid    = "GithubOidcProvider"
        Effect = "Allow"
        Action = [
          "iam:GetOpenIDConnectProvider", "iam:CreateOpenIDConnectProvider",
          "iam:DeleteOpenIDConnectProvider", "iam:UpdateOpenIDConnectProviderThumbprint",
          "iam:TagOpenIDConnectProvider", "iam:AddClientIDToOpenIDConnectProvider",
        ]
        Resource = "arn:aws:iam::*:oidc-provider/token.actions.githubusercontent.com"
      },
    ]
  })
}

# --- Plan role: pull requests, read-only -----------------------------------------

resource "aws_iam_role" "github_plan" {
  count = local.github
  name  = "${local.name}-github-plan"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Federated = aws_iam_openid_connect_provider.github[0].arn }
      Action    = "sts:AssumeRoleWithWebIdentity"
      Condition = {
        StringEquals = {
          "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
          # Pull requests inside this repo. Forks get no token at all.
          "token.actions.githubusercontent.com:sub" = "${local.github_sub}:pull_request"
        }
      }
    }]
  })
}

resource "aws_iam_role_policy_attachment" "github_plan_read" {
  count      = local.github
  role       = aws_iam_role.github_plan[0].name
  policy_arn = "arn:aws:iam::aws:policy/ReadOnlyAccess"
}

# ReadOnlyAccess can also read users' data: photos (S3), locations and dates
# (DynamoDB items) and e-mail addresses (Cognito users). `terraform plan` only
# reads how resources are configured, so the plan role is explicitly denied
# all three. A Deny always wins over an Allow.
resource "aws_iam_role_policy" "github_plan_no_photos" {
  count = local.github
  role  = aws_iam_role.github_plan[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "NoUserPhotos"
        Effect   = "Deny"
        Action   = ["s3:GetObject", "s3:GetObjectVersion"]
        Resource = "${aws_s3_bucket.photos.arn}/*"
      },
      {
        Sid    = "NoUserItems"
        Effect = "Deny"
        Action = [
          "dynamodb:GetItem", "dynamodb:BatchGetItem", "dynamodb:Query",
          "dynamodb:Scan", "dynamodb:PartiQLSelect",
        ]
        Resource = [aws_dynamodb_table.main.arn, "${aws_dynamodb_table.main.arn}/index/*"]
      },
      {
        Sid    = "NoUserAccounts"
        Effect = "Deny"
        Action = [
          "cognito-idp:ListUsers", "cognito-idp:ListUsersInGroup", "cognito-idp:AdminGetUser",
          "cognito-idp:AdminListGroupsForUser", "cognito-idp:AdminListDevices",
          "cognito-idp:AdminListUserAuthEvents",
        ]
        Resource = aws_cognito_user_pool.main.arn
      },
    ]
  })
}
