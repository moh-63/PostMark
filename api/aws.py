"""AWS clients, created once per Lambda container and reused.

Creating a boto3 client costs ~50-100 ms, so it happens once, on first use
(not at import time, so tests can set up fake AWS before anything connects).
"""

from functools import cache

import boto3
from botocore.config import Config

from api.config import settings


@cache
def s3():
    # Regional, virtual-hosted URLs (bucket.s3.eu-north-1.amazonaws.com).
    # Without this, presigned URLs for a new bucket can point at the global
    # endpoint, which redirects, and browsers drop CORS on redirects.
    return boto3.client(
        "s3",
        region_name=settings().region,
        config=Config(signature_version="s3v4", s3={"addressing_style": "virtual"}),
    )


@cache
def table():
    return boto3.resource("dynamodb", region_name=settings().region).Table(settings().table_name)


@cache
def cognito():
    return boto3.client("cognito-idp", region_name=settings().region)


def reset() -> None:
    """Forget cached clients (tests use this between fake AWS setups)."""
    for client in (s3, table, cognito):
        client.cache_clear()
    settings.cache_clear()
