terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.0"
    }
  }
}

provider "aws" {
  region  = "eu-north-1"
  profile = "postmark"
}

resource "aws_s3_bucket" "photos" {
  bucket_prefix = "postmark-photos-"

}


resource "aws_s3_bucket_public_access_block" "photos" {
  bucket                  = aws_s3_bucket.photos.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_iam_role" "hello_lambda" {
  name = "postmark-hello-lambda"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect    = "Allow"
        Principal = { Service = "lambda.amazonaws.com" }
        Action    = "sts:AssumeRole"
      }
    ]
  })

}

resource "aws_iam_role_policy_attachment" "hello_lambda_logs" {
  role       = aws_iam_role.hello_lambda.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_lambda_function" "hello" {
  function_name    = "postmark-hello"
  role             = aws_iam_role.hello_lambda.arn
  handler          = "api.handler.handler"
  runtime          = "python3.14"
  filename         = data.archive_file.api.output_path
  source_code_hash = data.archive_file.api.output_base64sha256
}

data "archive_file" "api" {
  type        = "zip"
  output_path = "${path.module}/../build/api.zip"

  dynamic "source" {
    for_each = fileset("${path.module}/..", "api/**/*.py")
    content {
      content  = file("${path.module}/../${source.value}")
      filename = source.value
    }
  }
}

