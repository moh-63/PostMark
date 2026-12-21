#!/usr/bin/env bash
# Browser end-to-end test of the deployed site (frontend/e2e/browser.mjs).
#
# Creates a temporary Cognito user with a random password, generates test
# photos (Lisbon as MPO, Porto, one without GPS, one fake), runs the test, and
# ALWAYS deletes the user and its data afterwards: through DELETE /account if
# the test stopped before doing that itself.
#
# Usage: scripts/e2e_browser.sh            (screenshots go to build/e2e-shots)
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
out() { terraform -chdir="$ROOT/infra" output -raw "$1"; }
AWS=(aws --region eu-north-1)
if [[ -n "${POSTMARK_PROFILE-postmark}" ]]; then AWS+=(--profile "${POSTMARK_PROFILE-postmark}"); fi

POOL=$(out user_pool_id) CLIENT=$(out user_pool_client_id) API=$(out api_url)
# SITE=http://localhost:5173 tests a local build against the real API (CORS allows that origin).
SITE="${SITE:-$(out site_url)}"
EMAIL="e2e-$(openssl rand -hex 4)@example.com"
PASSWORD="$(openssl rand -base64 18)"
[[ -n "${GITHUB_ACTIONS:-}" ]] && echo "::add-mask::$PASSWORD" # never shown in CI logs
WORK="$(mktemp -d)"
SHOTS="$ROOT/build/e2e-shots"

cleanup() {
  if "${AWS[@]}" cognito-idp admin-get-user --user-pool-id "$POOL" --username "$EMAIL" >/dev/null 2>&1; then
    TOKEN=$("${AWS[@]}" cognito-idp admin-initiate-auth --user-pool-id "$POOL" --client-id "$CLIENT" \
      --auth-flow ADMIN_USER_PASSWORD_AUTH --auth-parameters "USERNAME=$EMAIL,PASSWORD=$PASSWORD" \
      --query AuthenticationResult.AccessToken --output text)
    curl -s -o /dev/null -w "cleanup: DELETE /account -> %{http_code}\n" -X DELETE \
      -H "Authorization: Bearer $TOKEN" "$API/account"
  else
    echo "cleanup: the test deleted its account itself"
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT

python3 - "$WORK" <<'PY'
import sys
sys.path.insert(0, ".")
import worker.images  # noqa: F401  (HEIC/MPO support)
from tests.conftest import make_jpeg
d = sys.argv[1]
open(f"{d}/lisbon.jpg", "wb").write(make_jpeg(gps=(38.7223, -9.1393), taken="2026:07:14 18:30:00", size=(1600, 1200), fmt="MPO"))
open(f"{d}/porto.jpg", "wb").write(make_jpeg(gps=(41.1496, -8.6109), taken="2026:07:15 10:00:00", size=(1200, 1600)))
open(f"{d}/nogps.jpg", "wb").write(make_jpeg(gps=None, taken="2026:07:15 12:00:00"))
open(f"{d}/broken.jpg", "wb").write(b"this is not really a photo")
PY

"${AWS[@]}" cognito-idp admin-create-user --user-pool-id "$POOL" --username "$EMAIL" \
  --message-action SUPPRESS --user-attributes Name=email,Value="$EMAIL" Name=email_verified,Value=true >/dev/null
"${AWS[@]}" cognito-idp admin-set-user-password --user-pool-id "$POOL" --username "$EMAIL" \
  --password "$PASSWORD" --permanent

rm -rf "$SHOTS" && mkdir -p "$SHOTS"
cd frontend && SITE="$SITE" EMAIL="$EMAIL" PASSWORD="$PASSWORD" OUT="$SHOTS" \
  PHOTOS="$WORK/lisbon.jpg,$WORK/porto.jpg,$WORK/nogps.jpg,$WORK/broken.jpg" npm run --silent e2e
