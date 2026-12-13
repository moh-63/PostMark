"""Presigned uploads: the browser sends the photo straight to S3.

The API never handles the file bytes (that would cost Lambda time and hit
API Gateway's 10 MB payload limit). Instead it signs a short-lived S3 POST
policy that allows exactly one object: this key, this content type, at most
MAX_UPLOAD_BYTES. S3 enforces the policy, so the browser cannot change any
of it.
"""

import uuid

ALLOWED_CONTENT_TYPES = {"image/jpeg", "image/png", "image/heic"}
MAX_UPLOAD_BYTES = 20 * 1024 * 1024
EXTENSIONS = {"image/jpeg": "jpg", "image/png": "png", "image/heic": "heic"}
UPLOAD_URL_EXPIRES_SECONDS = 300


def validate_content_type(content_type):
    if content_type in ALLOWED_CONTENT_TYPES:
        return content_type
    raise ValueError(f"unsupported file type: {content_type}")


def upload_key(user_id: str, trip_id: str, photo_id: str, content_type: str) -> str:
    # The layout the worker expects: see worker/keys.py.
    return f"uploads/{user_id}/{trip_id}/{photo_id}.{EXTENSIONS[content_type]}"


def create_presigned_upload(s3_client, bucket, content_type, user_id, trip_id):
    validate_content_type(content_type)
    photo_id = str(uuid.uuid4())
    post = s3_client.generate_presigned_post(
        Bucket=bucket,
        Key=upload_key(user_id, trip_id, photo_id, content_type),
        Fields={"Content-Type": content_type},
        Conditions=[
            {"Content-Type": content_type},
            ["content-length-range", 1, MAX_UPLOAD_BYTES],
        ],
        ExpiresIn=UPLOAD_URL_EXPIRES_SECONDS,
    )
    return {"photo_id": photo_id, "url": post["url"], "fields": post["fields"]}
