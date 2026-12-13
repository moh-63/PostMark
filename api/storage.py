"""S3 helpers for the API: signed read URLs and deleting a user's files."""

from api import aws
from api.config import settings
from api.views import URL_EXPIRES_SECONDS


def sign(key: str) -> str:
    """A GET URL for one private object, valid for an hour.

    Signing is a local computation (no network call), so signing every
    thumbnail on a page costs microseconds.
    """
    return aws.s3().generate_presigned_url(
        "get_object",
        Params={"Bucket": settings().photos_bucket, "Key": key},
        ExpiresIn=URL_EXPIRES_SECONDS,
    )


def delete_prefixes(*prefixes: str) -> int:
    """Delete every object under the given prefixes. Returns how many."""
    s3, bucket, deleted = aws.s3(), settings().photos_bucket, 0
    paginator = s3.get_paginator("list_objects_v2")
    for prefix in prefixes:
        for page in paginator.paginate(Bucket=bucket, Prefix=prefix):
            objects = [{"Key": obj["Key"]} for obj in page.get("Contents", [])]
            if objects:  # one page = at most 1,000 keys = one delete request
                s3.delete_objects(Bucket=bucket, Delete={"Objects": objects, "Quiet": True})
                deleted += len(objects)
    return deleted
