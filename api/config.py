"""Project-wide constants and settings read from the environment.

The product name may change before launch (it collides with an existing
email service), so it is defined once here and imported everywhere else.
"""

import os
from dataclasses import dataclass
from functools import cache

APP_NAME = "Postmark"


@dataclass(frozen=True)
class Settings:
    photos_bucket: str
    table_name: str
    user_pool_id: str
    region: str


@cache
def settings() -> Settings:
    # Read once per Lambda container. Terraform sets these on the function.
    return Settings(
        photos_bucket=os.environ["PHOTOS_BUCKET"],
        table_name=os.environ["TABLE_NAME"],
        user_pool_id=os.environ.get("USER_POOL_ID", ""),
        region=os.environ.get("AWS_REGION") or os.environ.get("AWS_DEFAULT_REGION", "eu-north-1"),
    )
