# Copy to terraform.tfvars (gitignored) and fill in. Terraform reads it
# automatically. In CI the same values come from GitHub (see README).
github_repository = "your-github-user/postmark"
# Numeric ids: https://api.github.com/repos/OWNER/NAME -> "id" and "owner.id"
github_owner_id      = "12345678"
github_repository_id = "123456789"
alert_email          = "you@example.com"
# monthly_budget_usd = 5
