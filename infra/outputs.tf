output "api_url" {
  value = aws_apigatewayv2_api.main.api_endpoint
}

output "photos_bucket" {
  value = aws_s3_bucket.photos.bucket
}
