"""Upload helpers for Postmark.

Validates the requested file type, then creates a short-lived presigned S3 POST
whose policy limits the upload's type, size and destination key.
"""

import uuid

ALLOWED_CONTENT_TYPES = {"image/jpeg", "image/png", "image/heic"}
MAX_UPLOAD_BYTES = 20 * 1024 * 1024
EXTENSIONS = {"image/jpeg": ".jpg", "image/png": ".png", "image/heic": ".heic"}
UPLOAD_URL_EXPIRES_SECONDS = 300


def validate_content_type(content_type):
    if content_type in ALLOWED_CONTENT_TYPES:
        return content_type
    else:
        raise ValueError(f"unsupported file type: {content_type}")


def create_presigned_upload(s3_client, bucket, content_type):
    validate_content_type(content_type)

    key = f"uploads/{uuid.uuid4()}{EXTENSIONS[content_type]}"

    return s3_client.generate_presigned_post(
        Bucket=bucket,
        Key=key,
        Fields={"Content-Type": content_type},
        Conditions=[{"Content-Type": content_type}, ["content-length-range", 1, MAX_UPLOAD_BYTES]],
        ExpiresIn=UPLOAD_URL_EXPIRES_SECONDS,
    )
