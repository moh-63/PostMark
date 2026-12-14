#!/usr/bin/env bash
# Write frontend/.env.local from the Terraform outputs, so the frontend talks
# to the deployed API and Cognito pool. The file is gitignored (.env.*).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
out() { terraform -chdir="$ROOT/infra" output -raw "$1"; }

cat > "$ROOT/frontend/.env.local" <<ENV
VITE_API_URL=$(out api_url)
VITE_USER_POOL_ID=$(out user_pool_id)
VITE_USER_POOL_CLIENT_ID=$(out user_pool_client_id)
ENV
echo "wrote frontend/.env.local"
