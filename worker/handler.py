"""Lambda entry point: SQS messages carrying S3 "object created" events.

Uses SQS partial batch responses: the function returns the ids of the
messages that failed, and only those go back to the queue. Without this, one
bad photo would make the whole batch (up to 5 photos) be processed again.
"""

import json
import logging
import os
import time
from functools import cache
from urllib.parse import unquote_plus

import boto3

from worker import geocode
from worker.process import process_upload

logger = logging.getLogger()
logger.setLevel(logging.INFO)

geocode.warm_up()  # once per container, during Lambda init


@cache
def _aws():
    # Created once per Lambda container (reused across invocations), and only
    # when first needed, so tests can set up fake AWS before this runs.
    s3 = boto3.client("s3")
    table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
    return s3, table


def handler(event, context):
    s3, table = _aws()
    failures = []

    for message in event.get("Records", []):
        try:
            for bucket, key, etag in _s3_objects(message["body"]):
                started = time.perf_counter()
                outcome = process_upload(s3, table, bucket, key, etag)
                duration_ms = round((time.perf_counter() - started) * 1000)
                # Log ids, outcome and timing only: never GPS, places or note text.
                logger.info(
                    "photo handled",
                    extra={"s3_key": key, "outcome": outcome, "duration_ms": duration_ms},
                )
        except Exception:
            logger.exception("message failed", extra={"message_id": message["messageId"]})
            failures.append({"itemIdentifier": message["messageId"]})

    return {"batchItemFailures": failures}


def _s3_objects(body: str):
    """Yield (bucket, key, etag) for each object in an S3 event notification."""
    event = json.loads(body)
    # S3 sends one test message when the notification is first configured.
    if event.get("Event") == "s3:TestEvent":
        return
    for record in event.get("Records", []):
        s3 = record["s3"]
        # Keys arrive URL-encoded in events (a space becomes "+").
        key = unquote_plus(s3["object"]["key"])
        yield s3["bucket"]["name"], key, s3["object"].get("eTag")
