# Monitoring: alarms that e-mail a person, and a monthly budget.
#
# An alarm nobody receives is useless, so everything goes to one SNS topic
# with an e-mail subscription (var.alert_email; confirm the e-mail AWS sends).
# Alerts contain only metric names and counts: no user data.

resource "aws_sns_topic" "alerts" {
  name = "${local.name}-alerts"
  # Not KMS-encrypted on purpose: CloudWatch alarms cannot publish to a topic
  # encrypted with the AWS-managed SNS key, and alerts carry no user data.
}

resource "aws_sns_topic_subscription" "alerts_email" {
  count     = local.alert_email != null ? 1 : 0
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = local.alert_email
}

locals {
  alarm_actions = [aws_sns_topic.alerts.arn]
  # GitHub passes an unset secret as "", not null: treat both as "no e-mail".
  alert_email = var.alert_email == null ? null : (trimspace(var.alert_email) == "" ? null : trimspace(var.alert_email))
}

# The worker catches errors per message and hands failed messages back to SQS
# (partial batch responses), so Lambda's own Errors metric stays 0 even when
# photos fail (bug 004 was invisible to it). Count the worker's ERROR log
# lines instead.
resource "aws_cloudwatch_log_metric_filter" "worker_failures" {
  name           = "${local.name}-worker-message-failures"
  log_group_name = aws_cloudwatch_log_group.worker.name
  pattern        = "{ $.level = \"ERROR\" }"
  metric_transformation {
    name          = "WorkerMessageFailures"
    namespace     = "Postmark"
    value         = "1"
    default_value = "0"
  }
}

resource "aws_cloudwatch_metric_alarm" "worker_failures" {
  alarm_name          = "${local.name}-worker-message-failures"
  alarm_description   = "Photos failed processing (they will be retried; repeated failures end in the DLQ). See the worker log."
  namespace           = "Postmark"
  metric_name         = "WorkerMessageFailures"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 3 # a single retried conflict is normal; several is not
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
}

# Photos that failed 3 times. Each one is a user's photo that never appeared.
resource "aws_cloudwatch_metric_alarm" "dlq_not_empty" {
  alarm_name          = "${local.name}-dlq-not-empty"
  alarm_description   = "Messages in the uploads dead-letter queue: photos that failed 3 times."
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = aws_sqs_queue.uploads_dlq.name }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
}

# Messages waiting for more than 10 minutes: the worker is stuck or throttled.
resource "aws_cloudwatch_metric_alarm" "queue_stuck" {
  alarm_name          = "${local.name}-uploads-queue-stuck"
  alarm_description   = "The oldest upload has waited over 10 minutes to be processed."
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateAgeOfOldestMessage"
  dimensions          = { QueueName = aws_sqs_queue.uploads.name }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 600
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
}

# FastAPI turns exceptions into 500 responses, so the API's Lambda Errors
# metric also misses most failures: watch the 5xx responses users get.
resource "aws_cloudwatch_metric_alarm" "api_5xx" {
  alarm_name          = "${local.name}-api-5xx"
  alarm_description   = "The API answered with server errors (5xx)."
  namespace           = "AWS/ApiGateway"
  metric_name         = "5xx"
  dimensions          = { ApiId = aws_apigatewayv2_api.main.id, Stage = aws_apigatewayv2_stage.default.name }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 3
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
}

# Crashes, timeouts and out-of-memory in either function (errors the code
# could not catch, e.g. a 60 s timeout on a huge HEIC).
resource "aws_cloudwatch_metric_alarm" "lambda_errors" {
  for_each            = { api = aws_lambda_function.api.function_name, worker = aws_lambda_function.worker.function_name }
  alarm_name          = "${local.name}-${each.key}-lambda-errors"
  alarm_description   = "The ${each.key} Lambda crashed or timed out."
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = each.value }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
}

# Cost: e-mail at 80% of the monthly budget (actual) and when AWS forecasts
# going over it. Budgets is a global service that sends e-mail directly.
resource "aws_budgets_budget" "monthly" {
  count        = local.alert_email != null ? 1 : 0
  name         = "${local.name}-monthly"
  budget_type  = "COST"
  limit_amount = tostring(var.monthly_budget_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 80
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = [local.alert_email]
  }
  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "FORECASTED"
    subscriber_email_addresses = [local.alert_email]
  }
}
