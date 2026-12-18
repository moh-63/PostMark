output "api_url" {
  value = aws_apigatewayv2_api.main.api_endpoint
}

output "photos_bucket" {
  value = aws_s3_bucket.photos.bucket
}

output "table_name" {
  value = aws_dynamodb_table.main.name
}

output "uploads_dlq_url" {
  value = aws_sqs_queue.uploads_dlq.url
}

# Public by design: the frontend needs both to sign users in.
output "user_pool_id" {
  value = aws_cognito_user_pool.main.id
}

output "user_pool_client_id" {
  value = aws_cognito_user_pool_client.web.id
}

output "site_url" {
  value = "https://${aws_cloudfront_distribution.site.domain_name}"
}

output "site_bucket" {
  value = aws_s3_bucket.site.bucket
}

output "site_distribution_id" {
  value = aws_cloudfront_distribution.site.id
}

# Set these as GitHub repository variables (Settings -> Secrets and variables).
output "github_deploy_role_arn" {
  value = one(aws_iam_role.github_deploy[*].arn)
}

output "github_plan_role_arn" {
  value = one(aws_iam_role.github_plan[*].arn)
}

output "alerts_topic_arn" {
  value = aws_sns_topic.alerts.arn
}
