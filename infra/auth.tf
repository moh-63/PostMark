# Sign-in with Cognito. The browser signs in with aws-amplify/auth (SRP: the
# password itself is never sent), receives JWTs, and sends the access token
# to the API, where API Gateway verifies it before the Lambda runs.

resource "aws_cognito_user_pool" "main" {
  name                     = local.name
  username_attributes      = ["email"] # sign in with email; the user id is the token's `sub`
  auto_verified_attributes = ["email"]
  deletion_protection      = "INACTIVE" # keep `terraform destroy` working

  # Length over composition rules (current NIST advice): 10+ characters.
  password_policy {
    minimum_length                   = 10
    require_lowercase                = false
    require_uppercase                = false
    require_numbers                  = false
    require_symbols                  = false
    temporary_password_validity_days = 7
  }

  admin_create_user_config {
    allow_admin_create_user_only = !var.allow_self_signup
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }

  verification_message_template {
    default_email_option = "CONFIRM_WITH_CODE"
    email_subject        = "Your Postmark verification code"
    email_message        = "Your Postmark verification code is {####}"
  }

  # Changing the email needs the new address confirmed first.
  user_attribute_update_settings {
    attributes_require_verification_before_update = ["email"]
  }
}

resource "aws_cognito_user_pool_client" "web" {
  name         = "${local.name}-web"
  user_pool_id = aws_cognito_user_pool.main.id

  # A browser app cannot keep a secret, so the client has none.
  generate_secret = false
  # SRP for the browser. ADMIN_USER_PASSWORD_AUTH needs AWS IAM credentials
  # (never available to a browser); scripts/smoke_test_api.py uses it.
  explicit_auth_flows = [
    "ALLOW_USER_SRP_AUTH",
    "ALLOW_REFRESH_TOKEN_AUTH",
    "ALLOW_ADMIN_USER_PASSWORD_AUTH",
  ]

  # "Wrong email or password" for both cases: does not reveal which emails exist.
  prevent_user_existence_errors = "ENABLED"
  enable_token_revocation       = true

  access_token_validity  = 60
  id_token_validity      = 60
  refresh_token_validity = 30
  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "days"
  }
}
