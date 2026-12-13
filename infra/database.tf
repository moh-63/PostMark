# One DynamoDB table for everything (see worker/store.py for the key layout).
# Every read is "this user's trips/photos", so pk = user id answers all of
# them with one Query, and on-demand billing means no capacity planning.
resource "aws_dynamodb_table" "main" {
  name         = local.name
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "pk"
  range_key    = "sk"

  attribute {
    name = "pk"
    type = "S"
  }
  attribute {
    name = "sk"
    type = "S"
  }

  # DynamoDB deletes items whose expires_at (epoch seconds) has passed, for
  # free. Used by the daily upload counters.
  ttl {
    attribute_name = "expires_at"
    enabled        = true
  }

  server_side_encryption {
    enabled = true # AWS-owned key: no extra cost
  }
  # Point-in-time recovery is left off: it is billed per GB and this is a demo.
}
