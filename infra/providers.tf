provider "aws" {
  region  = var.region
  profile = var.aws_profile

  # Tags on every resource: makes the bill and the console easy to filter.
  default_tags {
    tags = {
      Project   = "postmark"
      Env       = var.env
      ManagedBy = "terraform"
    }
  }
}

locals {
  # Prefix for resource names, e.g. "postmark-dev-api".
  name = "postmark-${var.env}"

  # Origins allowed to call the API and upload to S3: the deployed site plus
  # any extra ones (the Vite dev server by default).
  allowed_origins = concat(["https://${aws_cloudfront_distribution.site.domain_name}"], var.allowed_origins)
}
