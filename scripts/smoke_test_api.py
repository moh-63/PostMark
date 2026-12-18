"""End-to-end smoke test of the deployed API, the way the browser uses it.

1. Creates a temporary Cognito user and signs in (admin flow, needs AWS creds).
2. Checks that the API refuses requests without a token.
3. Creates a trip, gets a presigned upload, POSTs a photo straight to S3.
4. Waits for the worker, then checks the trip page data and the thumbnail URL.
5. Deletes the account through the API (which also deletes the Cognito user).

Usage (from the repo root, after `terraform apply`):
    python scripts/smoke_test_api.py
"""

import json
import os
import secrets
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

import boto3
import certifi

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from tests.conftest import make_jpeg  # noqa: E402

# Verify HTTPS with certifi's CA bundle. python.org's macOS Python has no
# system certificates until "Install Certificates.command" is run, which made
# every request fail with CERTIFICATE_VERIFY_FAILED. Verification stays on.
TLS = ssl.create_default_context(cafile=certifi.where())


def terraform_output(name: str) -> str:
    return subprocess.run(
        ["terraform", "output", "-raw", name],
        cwd=ROOT / "infra",
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()


def call(method: str, url: str, token: str | None = None, body=None) -> tuple[int, dict | None]:
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, context=TLS) as response:
            raw = response.read()
            return response.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as error:
        return error.code, None


def post_to_s3(upload: dict, data: bytes) -> int:
    """multipart/form-data POST, as a browser <form> or FormData would send it."""
    boundary = uuid.uuid4().hex
    parts = []
    for name, value in upload["fields"].items():
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n')
        parts.append(f"{value}\r\n")
    parts.append(
        f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="p.jpg"\r\n'
        "Content-Type: image/jpeg\r\n\r\n"
    )
    body = "".join(parts).encode() + data + f"\r\n--{boundary}--\r\n".encode()
    request = urllib.request.Request(
        upload["url"],
        data=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        method="POST",
    )
    with urllib.request.urlopen(request, context=TLS) as response:
        return response.status


def check(condition: bool, message: str) -> None:
    print(("  ok    " if condition else "  FAIL  ") + message)
    if not condition:
        raise SystemExit(1)


def main() -> None:
    # Local: the "postmark" CLI profile. CI: POSTMARK_PROFILE="" -> OIDC credentials.
    profile = os.environ.get("POSTMARK_PROFILE", "postmark") or None
    session = boto3.Session(profile_name=profile, region_name="eu-north-1")
    cognito = session.client("cognito-idp")
    api = terraform_output("api_url")
    pool, client_id = terraform_output("user_pool_id"), terraform_output("user_pool_client_id")

    email = f"smoke-{uuid.uuid4().hex[:8]}@example.com"
    password = secrets.token_urlsafe(16)  # random, never printed or stored
    cognito.admin_create_user(UserPoolId=pool, Username=email, MessageAction="SUPPRESS")
    cognito.admin_set_user_password(
        UserPoolId=pool, Username=email, Password=password, Permanent=True
    )
    try:
        token = cognito.admin_initiate_auth(
            UserPoolId=pool,
            ClientId=client_id,
            AuthFlow="ADMIN_USER_PASSWORD_AUTH",
            AuthParameters={"USERNAME": email, "PASSWORD": password},
        )["AuthenticationResult"]["AccessToken"]
        print(f"signed in as a temporary user, API {api}")

        status, _ = call("GET", f"{api}/health")
        check(status == 200, "GET /health is public")

        # Bug 003: browsers send a CORS preflight (OPTIONS, no token) before
        # every call. Scripts never do, so check it explicitly.
        site = terraform_output("site_url")
        preflight = urllib.request.Request(
            f"{api}/trips",
            method="OPTIONS",
            headers={
                "Origin": site,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "authorization,content-type",
            },
        )
        with urllib.request.urlopen(preflight, context=TLS) as response:
            allowed = response.headers.get("Access-Control-Allow-Origin")
            check(
                response.status == 204 and allowed == site,
                "CORS preflight from the site is allowed",
            )
        status, _ = call("GET", f"{api}/trips")
        check(status == 401, "GET /trips without a token is refused by API Gateway")
        status, _ = call("GET", f"{api}/trips", token="not.a.jwt")
        check(status == 401, "GET /trips with a forged token is refused")

        status, trip = call("POST", f"{api}/trips", token, {"name": "Smoke test"})
        check(status == 201, "POST /trips creates a trip")
        trip_id = trip["trip_id"]

        status, body = call(
            "POST",
            f"{api}/trips/{trip_id}/uploads",
            token,
            {"files": [{"content_type": "image/jpeg"}]},
        )
        check(status == 201, "POST /uploads returns a presigned upload")
        upload = body["uploads"][0]
        check(post_to_s3(upload, make_jpeg()) == 204, "photo POSTed straight to S3")

        photo_url = f"{api}/trips/{trip_id}/photos/{upload['photo_id']}"
        started = time.time()
        while (status := call("GET", photo_url, token)[0]) == 404 and time.time() - started < 60:
            time.sleep(1)
        status, photo = call("GET", photo_url, token)
        check(status == 200 and photo["status"] == "processed", "worker processed the photo")
        print(f"        ({time.time() - started:.1f} s after upload)")
        check(photo["city"] == "Lisbon", "photo placed in Lisbon")

        status, detail = call("GET", f"{api}/trips/{trip_id}", token)
        check(status == 200 and detail["pins"][0]["city"] == "Lisbon", "trip page has a pin")
        check(detail["trip"]["stats"]["photos"] == 1, "trip stats count the photo")

        with urllib.request.urlopen(photo["thumb_url"], context=TLS) as response:
            check(response.headers["Content-Type"] == "image/jpeg", "signed thumbnail URL works")

        status, _ = call("DELETE", f"{api}/account", token)
        check(status == 204, "DELETE /account removes data and the sign-in")
        users = cognito.list_users(UserPoolId=pool, Filter=f'email = "{email}"')["Users"]
        check(users == [], "Cognito user is gone")
        print("all checks passed")
    finally:
        try:  # if a check failed before DELETE /account, still remove the user
            cognito.admin_delete_user(UserPoolId=pool, Username=email)
        except cognito.exceptions.UserNotFoundException:
            pass


if __name__ == "__main__":
    main()
