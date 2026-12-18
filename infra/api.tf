# API Lambda (FastAPI + Mangum) behind an HTTP API Gateway with a Cognito
# JWT authorizer.
# Build first: scripts/build.sh api   (fills build/api with code + arm64 wheels)

data "archive_file" "api" {
  type        = "zip"
  source_dir  = "${path.module}/../build/api"
  output_path = "${path.module}/../build/api.zip"
}

resource "aws_iam_role" "api" {
  name = "${local.name}-api"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy_attachment" "api_logs" {
  role       = aws_iam_role.api.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

# Created explicitly so logs expire; Lambda's auto-created groups keep logs forever.
# Least privilege: only this user-data bucket, table and user pool.
resource "aws_iam_role_policy" "api" {
  role = aws_iam_role.api.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        # PutObject on uploads/ is what the presigned POST is signed with.
        Effect   = "Allow"
        Action   = ["s3:PutObject", "s3:DeleteObject"]
        Resource = "${aws_s3_bucket.photos.arn}/uploads/*"
      },
      {
        # GetObject on thumbs/ is what signed thumbnail URLs are signed with.
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:DeleteObject"]
        Resource = "${aws_s3_bucket.photos.arn}/thumbs/*"
      },
      {
        # Deleting a photo, trip or account also deletes quarantined uploads.
        Effect   = "Allow"
        Action   = ["s3:DeleteObject"]
        Resource = "${aws_s3_bucket.photos.arn}/rejected/*"
      },
      {
        # Listing is needed to delete a trip's or account's files by prefix.
        Effect   = "Allow"
        Action   = ["s3:ListBucket"]
        Resource = aws_s3_bucket.photos.arn
      },
      {
        Effect = "Allow"
        Action = [
          "dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem",
          "dynamodb:DeleteItem", "dynamodb:Query", "dynamodb:BatchWriteItem",
        ]
        Resource = aws_dynamodb_table.main.arn
      },
      {
        # "Delete my account" removes the sign-in too.
        Effect   = "Allow"
        Action   = ["cognito-idp:AdminDeleteUser"]
        Resource = aws_cognito_user_pool.main.arn
      },
    ]
  })
}

resource "aws_cloudwatch_log_group" "api" {
  name              = "/aws/lambda/${local.name}-api"
  retention_in_days = 14
}

resource "aws_lambda_function" "api" {
  function_name    = "${local.name}-api"
  role             = aws_iam_role.api.arn
  handler          = "api.main.handler"
  runtime          = "python3.14"
  architectures    = ["arm64"] # Graviton: ~20% cheaper than x86
  memory_size      = 512       # FastAPI cold start is ~2x faster than at 256 MB
  timeout          = 10
  filename         = data.archive_file.api.output_path
  source_code_hash = data.archive_file.api.output_base64sha256

  environment {
    variables = {
      PHOTOS_BUCKET = aws_s3_bucket.photos.bucket
      TABLE_NAME    = aws_dynamodb_table.main.name
      USER_POOL_ID  = aws_cognito_user_pool.main.id
    }
  }

  # Lambda writes each log line as JSON, filterable in Logs Insights.
  logging_config {
    log_format = "JSON"
    log_group  = aws_cloudwatch_log_group.api.name
  }
}

resource "aws_apigatewayv2_api" "main" {
  name          = "${local.name}-api"
  protocol_type = "HTTP"

  # CORS: only listed origins may call the API from a browser. Preflight
  # (OPTIONS) requests are answered by the "preflight" route below.
  cors_configuration {
    allow_origins = local.allowed_origins
    allow_methods = ["GET", "POST", "PATCH", "DELETE"]
    allow_headers = ["authorization", "content-type"]
    max_age       = 3600
  }
}

# Verifies the Cognito access token (signature, expiry, issuer, client id)
# before the Lambda runs. Invalid or missing token -> 401, Lambda never called.
resource "aws_apigatewayv2_authorizer" "cognito" {
  api_id           = aws_apigatewayv2_api.main.id
  name             = "cognito"
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]
  jwt_configuration {
    issuer   = "https://cognito-idp.${var.region}.amazonaws.com/${aws_cognito_user_pool.main.id}"
    audience = [aws_cognito_user_pool_client.web.id]
  }
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.main.id
  name        = "$default"
  auto_deploy = true

  # Caps requests per second for the whole API: limits billing abuse.
  default_route_settings {
    throttling_rate_limit  = 10
    throttling_burst_limit = 20
  }
}

resource "aws_apigatewayv2_integration" "api" {
  api_id                 = aws_apigatewayv2_api.main.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.api.invoke_arn
  payload_format_version = "2.0"
}

# Public routes: health check and the interactive API docs.
resource "aws_apigatewayv2_route" "public" {
  for_each  = toset(["GET /health", "GET /docs", "GET /openapi.json"])
  api_id    = aws_apigatewayv2_api.main.id
  route_key = each.value
  target    = "integrations/${aws_apigatewayv2_integration.api.id}"
}

# CORS preflight: browsers send OPTIONS before every cross-origin call, and
# never with the Authorization header. Without this route, OPTIONS falls
# into $default, the JWT authorizer answers 401, and the browser blocks every
# API call (bug 003, docs/bugs/003-cors-preflight-blocked-by-authorizer.md).
# No authorizer. It needs the integration (a route without one is ignored
# and OPTIONS falls into $default again); FastAPI answers 204 and API
# Gateway adds the CORS headers from the configuration above.
resource "aws_apigatewayv2_route" "preflight" {
  api_id    = aws_apigatewayv2_api.main.id
  route_key = "OPTIONS /{proxy+}"
  target    = "integrations/${aws_apigatewayv2_integration.api.id}"
}

# Everything else requires a valid sign-in. $default catches every other
# method and path, so a new FastAPI route is protected without touching
# Terraform: secure by default.
resource "aws_apigatewayv2_route" "private" {
  api_id             = aws_apigatewayv2_api.main.id
  route_key          = "$default"
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.cognito.id
}

resource "aws_lambda_permission" "api_gateway" {
  statement_id  = "AllowAPIGatewayInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.main.execution_arn}/*/*"
}
