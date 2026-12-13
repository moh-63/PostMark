variable "env" {
  description = "Environment name, part of every resource name (dev, demo...). A second environment is a copy with a different value."
  type        = string
  default     = "dev"
}

variable "region" {
  description = "AWS region. The account only allows eu-north-1."
  type        = string
  default     = "eu-north-1"
}

variable "aws_profile" {
  description = "Local AWS CLI profile. Set to null in CI, which uses OIDC credentials instead."
  type        = string
  default     = "postmark"
  nullable    = true
}
