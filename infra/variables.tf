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
  description = "Local AWS CLI profile. CI sets it to \"\" and uses its OIDC credentials instead."
  type        = string
  default     = "postmark"
}

variable "worker_memory_mb" {
  description = "Worker Lambda memory. CPU is allocated in proportion: 1769 MB = one full vCPU. Chosen by benchmark (README, Performance)."
  type        = number
  default     = 1769
}

variable "worker_max_concurrency" {
  description = "Most worker Lambdas running at once (2 to 1000). Caps cost and protects the account's concurrency limit (10 on new accounts)."
  type        = number
  default     = 5 # leaves 5 of the account's 10 for the API
}

variable "allowed_origins" {
  description = "Extra web origins allowed to call the API and upload to S3 (CORS). The CloudFront site is always allowed."
  type        = list(string)
  default     = ["http://localhost:5173"] # Vite dev server
}

variable "allow_self_signup" {
  description = "Let anyone create an account. Set false for an invite-only public demo (accounts then created in the Cognito console)."
  type        = bool
  default     = true
}

variable "github_repository" {
  description = "GitHub repo allowed to deploy, as owner/name. Null: no CI roles. CI passes github.repository."
  type        = string
  default     = null
}

variable "github_owner_id" {
  description = "Numeric GitHub user/org id of the repository owner. CI passes github.repository_owner_id."
  type        = string
  default     = null
}

variable "github_repository_id" {
  description = "Numeric GitHub repository id. CI passes github.repository_id."
  type        = string
  default     = null
}

variable "alert_email" {
  description = "E-mail for alarms and budget alerts. Personal data: keep it in terraform.tfvars (gitignored) or a GitHub secret, never in git."
  type        = string
  default     = null
  sensitive   = true
}

variable "monthly_budget_usd" {
  description = "Monthly AWS budget; e-mails at 80% (actual) and when forecast to exceed it."
  type        = number
  default     = 5
}
