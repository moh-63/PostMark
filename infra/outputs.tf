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
