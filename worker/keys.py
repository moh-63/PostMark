"""S3 key layout: the contract between the upload API and the worker.

    uploads/{user_id}/{trip_id}/{photo_id}.{ext}    original, written by the browser
    rejected/{user_id}/{trip_id}/{photo_id}.{ext}   quarantined original, deleted after 7 days
    thumbs/{user_id}/{trip_id}/{photo_id}/sm.jpg    400 px, for the map and grid
    thumbs/{user_id}/{trip_id}/{photo_id}/md.jpg    1600 px, for the photo panel

Why the ids live in the key: the S3 event only tells the worker the key, so
the key must say whose photo it is and which trip it belongs to. The API
builds the key from the verified login, so a user cannot write into another
user's folder (the presigned POST fixes the exact key).
"""

import re
from dataclasses import dataclass

# Ids are UUIDs (Cognito sub, our own uuid4s). Checking the shape blocks keys
# like "../" or very long values from ever reaching DynamoDB.
_ID = r"[A-Za-z0-9-]{1,64}"
_UPLOAD_KEY = re.compile(rf"^uploads/({_ID})/({_ID})/({_ID})\.(jpg|png|heic)$")

THUMB_SIZES = {"sm": 400, "md": 1600}


class InvalidKey(ValueError):
    """The object key does not follow the upload layout."""


@dataclass(frozen=True)
class UploadKey:
    user_id: str
    trip_id: str
    photo_id: str
    ext: str

    @property
    def original(self) -> str:
        return f"uploads/{self.user_id}/{self.trip_id}/{self.photo_id}.{self.ext}"

    @property
    def quarantine(self) -> str:
        return f"rejected/{self.user_id}/{self.trip_id}/{self.photo_id}.{self.ext}"

    def thumb(self, size: str) -> str:
        return f"thumbs/{self.user_id}/{self.trip_id}/{self.photo_id}/{size}.jpg"


def parse_upload_key(key: str) -> UploadKey:
    match = _UPLOAD_KEY.match(key)
    if not match:
        raise InvalidKey(f"not an upload key: {key!r}")
    return UploadKey(*match.groups())
