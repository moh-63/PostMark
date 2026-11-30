"""Lambda entry point for POST /upload-url.

Reads the requested content type from the JSON request body, gets the bucket name
from the PHOTOS_BUCKET environment variable, and returns a presigned upload.
"""

import json
import os

import boto3

from api.upload import create_presigned_upload

s3 = boto3.client("s3")


def _response(status_code, body):
    return {
        "statusCode": status_code,
        "headers": {"Content-Type": "application/json"},
        "body": json.dumps(body),
    }


def handler(event, context):
    try:
        request = json.loads(event.get("body") or "{}")
        content_type = request.get("content_type")
        bucket = os.environ["PHOTOS_BUCKET"]

        upload = create_presigned_upload(s3, bucket, content_type)
    except ValueError as error:
        return _response(400, {"error": str(error)})

    return _response(200, upload)
