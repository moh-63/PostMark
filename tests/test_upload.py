import boto3
import pytest

from api.upload import create_presigned_upload, validate_content_type
from worker.keys import parse_upload_key


def test_accepts_jpeg():
    assert validate_content_type("image/jpeg") == "image/jpeg"


def test_rejects_pdf_and_names_the_type():
    with pytest.raises(ValueError, match="application/pdf"):
        validate_content_type("application/pdf")


@pytest.fixture
def s3_client():
    return boto3.client(
        "s3",
        region_name="eu-north-1",
        aws_access_key_id="testing",
        aws_secret_access_key="testing",
    )


def test_key_follows_the_layout_the_worker_expects(s3_client):
    result = create_presigned_upload(s3_client, "bucket", "image/heic", "user-1", "trip-1")

    key = parse_upload_key(result["fields"]["key"])  # the worker's own parser
    assert (key.user_id, key.trip_id, key.photo_id) == ("user-1", "trip-1", result["photo_id"])
    assert key.ext == "heic"


def test_each_upload_gets_a_unique_photo_id(s3_client):
    first = create_presigned_upload(s3_client, "bucket", "image/jpeg", "u", "t")
    second = create_presigned_upload(s3_client, "bucket", "image/jpeg", "u", "t")

    assert first["photo_id"] != second["photo_id"]


def test_policy_fixes_type_and_size(s3_client):
    import base64
    import json

    result = create_presigned_upload(s3_client, "bucket", "image/png", "u", "t")
    policy = json.loads(base64.b64decode(result["fields"]["policy"]))

    assert {"Content-Type": "image/png"} in policy["conditions"]
    assert ["content-length-range", 1, 20 * 1024 * 1024] in policy["conditions"]


def test_rejects_unsupported_type(s3_client):
    with pytest.raises(ValueError, match="application/pdf"):
        create_presigned_upload(s3_client, "bucket", "application/pdf", "u", "t")
