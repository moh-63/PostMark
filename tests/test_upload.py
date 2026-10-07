import boto3
import pytest

from api.upload import create_presigned_upload, validate_content_type


def test_accepts_jpeg():
    result = validate_content_type("image/jpeg")

    assert result == "image/jpeg"


def test_rejects_pdf():
    with pytest.raises(ValueError):
        validate_content_type("application/pdf")


def test_error_message_names_the_type():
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


def test_presigned_upload_key_is_in_uploads_folder(s3_client):
    result = create_presigned_upload(s3_client, "test-bucket", "image/jpeg")
    key = result["fields"]["key"]
    assert key.startswith("uploads/")
    assert key.endswith(".jpg")


def test_each_upload_gets_a_unique_key(s3_client):
    result1 = create_presigned_upload(s3_client, "test-bucket", "image/jpeg")
    result2 = create_presigned_upload(s3_client, "test-bucket", "image/jpeg")
    key1 = result1["fields"]["key"]
    key2 = result2["fields"]["key"]
    assert key1 != key2


def test_presigned_upload_rejects_unsupported_type(s3_client):
    with pytest.raises(ValueError, match="application/pdf"):
        create_presigned_upload(s3_client, "test-bucket", "application/pdf")
