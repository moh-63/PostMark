terraform {
  # 1.10 is the first version with S3-native state locking (use_lockfile).
  required_version = ">= 1.10"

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

  # State lives in S3 so the laptop and CI share one copy. The bucket name is
  # account-specific, so it is passed at init time instead of committed:
  #   terraform init -backend-config=backend.hcl
  # use_lockfile writes a .tflock object next to the state so two applies can
  # never run at once; no DynamoDB lock table needed.
  backend "s3" {
    key          = "postmark/terraform.tfstate"
    region       = "eu-north-1"
    encrypt      = true
    use_lockfile = true
  }
}
