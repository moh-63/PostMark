# Async processing pipeline:
#   S3 "object created" (uploads/) -> SQS queue -> worker Lambda
#   failed 3 times -> dead-letter queue (alarm comes with monitoring)

locals {
  worker_timeout = 60 # seconds; a 20 MB HEIC takes a few seconds at 1 GB
}

# --- Queues -----------------------------------------------------------------

resource "aws_sqs_queue" "uploads_dlq" {
  name                      = "${local.name}-uploads-dlq"
  message_retention_seconds = 1209600 # 14 days, the maximum: time to investigate
  sqs_managed_sse_enabled   = true
}

resource "aws_sqs_queue" "uploads" {
  name                    = "${local.name}-uploads"
  sqs_managed_sse_enabled = true
  # AWS advice: at least 6x the function timeout, so a message is not handed
  # to a second worker while the first is still processing it.
  visibility_timeout_seconds = 6 * local.worker_timeout

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.uploads_dlq.arn
    maxReceiveCount     = 3 # retries for temporary errors, then give up
  })
}

# Only our photos bucket may send messages to the queue.
resource "aws_sqs_queue_policy" "uploads" {
  queue_url = aws_sqs_queue.uploads.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "s3.amazonaws.com" }
      Action    = "sqs:SendMessage"
      Resource  = aws_sqs_queue.uploads.arn
      Condition = { ArnEquals = { "aws:SourceArn" = aws_s3_bucket.photos.arn } }
    }]
  })
}

# Only originals trigger processing; the worker's own thumbnails (thumbs/)
# must not, or it would process its output forever.
resource "aws_s3_bucket_notification" "photos" {
  bucket = aws_s3_bucket.photos.id
  queue {
    queue_arn     = aws_sqs_queue.uploads.arn
    events        = ["s3:ObjectCreated:*"]
    filter_prefix = "uploads/"
  }
  depends_on = [aws_sqs_queue_policy.uploads]
}

# --- Code package -------------------------------------------------------------
# The worker zip is ~56 MB (numpy + scipy for geocoding), above Lambda's 50 MB
# direct-upload limit, so it is uploaded to S3 and Lambda reads it from there.

resource "aws_s3_bucket" "artifacts" {
  bucket_prefix = "${local.name}-artifacts-"
  force_destroy = true # build outputs only; safe to delete on destroy
}

resource "aws_s3_bucket_public_access_block" "artifacts" {
  bucket                  = aws_s3_bucket.artifacts.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

data "archive_file" "worker" {
  type        = "zip"
  source_dir  = "${path.module}/../build/worker"
  output_path = "${path.module}/../build/worker.zip"
}

resource "aws_s3_object" "worker_zip" {
  bucket = aws_s3_bucket.artifacts.id
  key    = "worker/${data.archive_file.worker.output_md5}.zip"
  source = data.archive_file.worker.output_path
}

# --- Function -----------------------------------------------------------------

resource "aws_iam_role" "worker" {
  name = "${local.name}-worker"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy_attachment" "worker_logs" {
  role       = aws_iam_role.worker.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

# Least privilege: read/delete originals, write thumbnails, read/update its own
# table rows, consume its own queue. Nothing else.
resource "aws_iam_role_policy" "worker" {
  role = aws_iam_role.worker.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:DeleteObject"]
        Resource = "${aws_s3_bucket.photos.arn}/uploads/*"
      },
      {
        # thumbs/: generated thumbnails. rejected/: quarantined bad uploads.
        Effect   = "Allow"
        Action   = ["s3:PutObject"]
        Resource = ["${aws_s3_bucket.photos.arn}/thumbs/*", "${aws_s3_bucket.photos.arn}/rejected/*"]
      },
      {
        # Without ListBucket, S3 reports a missing object as 403, not 404.
        Effect    = "Allow"
        Action    = ["s3:ListBucket"]
        Resource  = aws_s3_bucket.photos.arn
        Condition = { StringLike = { "s3:prefix" = ["uploads/*"] } }
      },
      {
        # No PutItem: the worker may only update, never replace, an item.
        # ConditionCheckItem: "does the trip still exist?" inside the transaction.
        Effect   = "Allow"
        Action   = ["dynamodb:GetItem", "dynamodb:UpdateItem", "dynamodb:ConditionCheckItem"]
        Resource = aws_dynamodb_table.main.arn
      },
      {
        Effect   = "Allow"
        Action   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"]
        Resource = aws_sqs_queue.uploads.arn
      },
    ]
  })
}

resource "aws_cloudwatch_log_group" "worker" {
  name              = "/aws/lambda/${local.name}-worker"
  retention_in_days = 14
}

resource "aws_lambda_function" "worker" {
  function_name    = "${local.name}-worker"
  role             = aws_iam_role.worker.arn
  handler          = "worker.handler.handler"
  runtime          = "python3.14"
  architectures    = ["arm64"]
  memory_size      = var.worker_memory_mb
  timeout          = local.worker_timeout
  s3_bucket        = aws_s3_object.worker_zip.bucket
  s3_key           = aws_s3_object.worker_zip.key
  source_code_hash = data.archive_file.worker.output_base64sha256

  environment {
    variables = {
      TABLE_NAME = aws_dynamodb_table.main.name
    }
  }

  logging_config {
    log_format = "JSON"
    log_group  = aws_cloudwatch_log_group.worker.name
  }
}

resource "aws_lambda_event_source_mapping" "uploads" {
  event_source_arn = aws_sqs_queue.uploads.arn
  function_name    = aws_lambda_function.worker.arn
  batch_size       = 5
  # Return failed message ids instead of failing the whole batch.
  function_response_types = ["ReportBatchItemFailures"]

  # Caps how many workers run at once (limits cost if someone floods uploads).
  # Used instead of reserved concurrency, which new accounts (limit 10) cannot set.
  scaling_config {
    maximum_concurrency = var.worker_max_concurrency
  }
}
