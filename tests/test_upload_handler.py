import json

import boto3
import pytest

from api import upload_handler
from api.upload_handler import handler


@pytest.fixture(autouse=True)
def fake_aws_env(monkeypatch):
    monkeypatch.setenv("PHOTOS_BUCKET", "test-bucket")
    # The handler's real client is created at import time, before this fixture runs,
    # so replace it with one that has fake credentials. Signing never contacts AWS.
    fake_s3 = boto3.client(
        "s3",
        region_name="eu-north-1",
        aws_access_key_id="testing",
        aws_secret_access_key="testing",
    )
    monkeypatch.setattr(upload_handler, "s3", fake_s3)


def test_valid_request_returns_200():
    event = {"body": json.dumps({"content_type": "image/jpeg"})}

    response = handler(event, None)

    assert response["statusCode"] == 200


def test_unsupported_type_returns_400():
    event = {"body": json.dumps({"content_type": "application/pdf"})}

    response = handler(event, None)

    assert response["statusCode"] == 400


def test_invalid_json_returns_400():
    event = {"body": "not json"}

    response = handler(event, None)

    assert response["statusCode"] == 400


def test_missing_body_returns_400():
    event = {}

    response = handler(event, None)

    assert response["statusCode"] == 400
