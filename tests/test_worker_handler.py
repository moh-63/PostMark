import json
from urllib.parse import quote_plus

import pytest

from tests.conftest import BUCKET, PHOTO, TRIP, UPLOAD_KEY, USER, make_jpeg
from worker import handler as worker_handler


@pytest.fixture(autouse=True)
def fresh_clients():
    # The handler caches its AWS clients; build them inside each test's moto.
    worker_handler._aws.cache_clear()
    yield
    worker_handler._aws.cache_clear()


def sqs_message(message_id: str, key: str, bucket: str = BUCKET) -> dict:
    s3_event = {"Records": [{"s3": {"bucket": {"name": bucket}, "object": {"key": key}}}]}
    return {"messageId": message_id, "body": json.dumps(s3_event)}


def test_only_the_failed_message_is_returned_for_retry(aws):
    s3, _ = aws
    s3.put_object(Bucket=BUCKET, Key=UPLOAD_KEY, Body=make_jpeg())
    event = {
        "Records": [
            sqs_message("good", UPLOAD_KEY),
            sqs_message("bad", UPLOAD_KEY, bucket="bucket-that-does-not-exist"),
            {"messageId": "garbage", "body": "not json"},
        ]
    }

    result = worker_handler.handler(event, None)

    failed = {f["itemIdentifier"] for f in result["batchItemFailures"]}
    assert failed == {"bad", "garbage"}


def test_s3_test_event_is_acknowledged(aws):
    event = {"Records": [{"messageId": "t", "body": json.dumps({"Event": "s3:TestEvent"})}]}

    assert worker_handler.handler(event, None) == {"batchItemFailures": []}


def test_url_encoded_keys_are_decoded(aws):
    s3, table = aws
    s3.put_object(Bucket=BUCKET, Key=UPLOAD_KEY, Body=make_jpeg())

    worker_handler.handler({"Records": [sqs_message("m", quote_plus(UPLOAD_KEY))]}, None)

    assert "Item" in table.get_item(Key={"pk": f"USER#{USER}", "sk": f"PHOTO#{TRIP}#{PHOTO}"})
