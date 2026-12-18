#!/usr/bin/env bash
# Build the frontend and upload it to the site bucket behind CloudFront.
#
# Caching, and why no CloudFront invalidation is needed:
#   assets/*  have content hashes in their names (app.3f9c1.js), so a new
#             build has new names: cache them for a year, "immutable".
#   *.html    keep the same names, so they are "no-cache": browsers and
#             CloudFront check for a new version on every visit.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# Local runs use the "postmark" CLI profile; CI sets POSTMARK_PROFILE="" and
# uses the credentials GitHub's OIDC role put in the environment.
PROFILE_ARGS=()
if [[ -n "${POSTMARK_PROFILE-postmark}" ]]; then PROFILE_ARGS=(--profile "${POSTMARK_PROFILE-postmark}"); fi
out() { terraform -chdir="$ROOT/infra" output -raw "$1"; }

"$ROOT/scripts/frontend_env.sh"
cd "$ROOT/frontend"
npm ci --no-audit --no-fund
npm test
npm run build

BUCKET="$(out site_bucket)"
# 1. Assets first, so new HTML never points at files that are not there yet.
aws s3 sync dist/assets "s3://$BUCKET/assets" ${PROFILE_ARGS[@]+"${PROFILE_ARGS[@]}"} \
  --cache-control "public, max-age=31536000, immutable"
# 2. Then the pages.
aws s3 sync dist "s3://$BUCKET" ${PROFILE_ARGS[@]+"${PROFILE_ARGS[@]}"} --exclude "assets/*" \
  --cache-control "no-cache" --content-type "text/html; charset=utf-8"
# 3. Remove files from older builds.
aws s3 sync dist "s3://$BUCKET" ${PROFILE_ARGS[@]+"${PROFILE_ARGS[@]}"} --delete --size-only

echo "deployed: $(out site_url)"
