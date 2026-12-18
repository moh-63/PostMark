# One-time setup: the S3 bucket that stores the main Terraform state.
#
# Why a separate root: the main config keeps its state in this bucket, so the
# bucket cannot be created by that same config (chicken and egg). This tiny
# root keeps its own state locally; it holds one bucket and rarely changes.
#
# Run once:  terraform init && terraform apply
# Then copy the bucket name from the output into ../backend.hcl.

terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

provider "aws" {
  region  = "eu-north-1"
  profile = "postmark"
}

resource "aws_s3_bucket" "tfstate" {
  bucket_prefix = "postmark-tfstate-"

  # State is the only record of what Terraform built; never delete it by accident.
  lifecycle {
    prevent_destroy = true
  }
}

# Versioning keeps every old state file, so a broken apply can be rolled back.
resource "aws_s3_bucket_versioning" "tfstate" {
  bucket = aws_s3_bucket.tfstate.id
  versioning_configuration {
    status = "Enabled"
  }
}

# State can contain secrets and resource IDs: encrypt it and block public access.
resource "aws_s3_bucket_server_side_encryption_configuration" "tfstate" {
  bucket = aws_s3_bucket.tfstate.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_public_access_block" "tfstate" {
  bucket                  = aws_s3_bucket.tfstate.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

output "state_bucket" {
  value = aws_s3_bucket.tfstate.bucket
}
