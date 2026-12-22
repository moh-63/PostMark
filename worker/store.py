"""DynamoDB writes for processed photos.

Table layout (one table, see STACK.md):
    pk = USER#{user_id}
    sk = PHOTO#{trip_id}#{photo_id}     -> "all photos of a trip" is one Query
         TRIP#{trip_id}                  -> trip records (written by the API)

Two rules make the worker safe under SQS's at-least-once delivery:

1. Update, never replace. The worker SETs only the attributes it owns
   (WORKER_ATTRIBUTES) with UpdateItem. A PutItem would replace the whole
   item and silently delete anything the API stored, such as a journal note.
2. Conditional write. Each result records the S3 ETag (a fingerprint of the
   file) and PROCESSOR_VERSION. If the same file was already processed by the
   same version, the condition fails and the duplicate does nothing.
3. The trip must still exist. The write is a transaction: "the TRIP item
   exists" AND "update the photo". If the user deleted the trip while this
   photo was being processed, nothing is written, so a deleted trip can
   never get a photo back.
"""

import random
import time
from datetime import UTC, datetime
from decimal import Decimal

from botocore.exceptions import ClientError

# Bump when processing changes (e.g. new thumbnail size) so stored photos can
# be reprocessed: the condition lets a newer version overwrite older results.
# 2: MPO photos accepted (bug 005), so photos rejected by version 1 may now
#    be processed: the version check lets a re-run overwrite their result.
# 3: city grouping scales with city size (Barcelona showed up as districts), so
#    existing photos are regrouped when reprocessed.
# 4: a city no longer takes in neighbouring municipalities (Badalona is not
#    Barcelona).
PROCESSOR_VERSION = 4

# Every attribute the worker may write. Anything else on the item (note,
# note_updated_at, created_at...) belongs to the API and is never touched.
WORKER_ATTRIBUTES = (
    "photo_id",
    "trip_id",
    "status",
    "reject_reason",
    "original_key",
    "thumb_sm_key",
    "thumb_md_key",
    "width",
    "height",
    "taken_at",
    "taken_date",
    "utc_offset",
    "lat",
    "lon",
    "place",
    "city",
    "country",
    "country_code",
    "source_etag",
    "processor_version",
    "processed_at",
)


def photo_key(user_id: str, trip_id: str, photo_id: str) -> dict:
    return {"pk": f"USER#{user_id}", "sk": f"PHOTO#{trip_id}#{photo_id}"}


def already_processed(table, key: dict, etag: str) -> bool:
    """Cheap early check so a duplicate message skips the download and resize."""
    item = table.get_item(
        Key=key,
        ProjectionExpression="source_etag, processor_version",
        ConsistentRead=True,
    ).get("Item")
    return bool(
        item
        and item.get("source_etag") == etag
        and int(item.get("processor_version", 0)) >= PROCESSOR_VERSION
    )


SAVED, DUPLICATE, TRIP_GONE = "saved", "duplicate", "trip_gone"

# Retries for transaction conflicts (bug 004): pauses of up to 0.1, 0.2, 0.4,
# ... seconds, at most ~3 s in total, well inside the 60 s function timeout.
CONFLICT_ATTEMPTS = 6
CONFLICT_BASE_DELAY = 0.05
_sleep = time.sleep  # replaced in tests


def save_result(table, key: dict, attributes: dict, etag: str) -> str:
    """Write the worker's attributes. Returns SAVED, DUPLICATE or TRIP_GONE.

    Attributes set to None are REMOVEd, so reprocessing that finds less
    (e.g. no place any more) does not leave stale values behind.
    """
    unknown = set(attributes) - set(WORKER_ATTRIBUTES)
    if unknown:
        raise ValueError(f"worker may not write {sorted(unknown)}")

    values = {
        **attributes,
        "source_etag": etag,
        "processor_version": PROCESSOR_VERSION,
        "processed_at": datetime.now(UTC).isoformat(timespec="seconds"),
    }
    to_set = {name: _to_dynamo(v) for name, v in values.items() if v is not None}
    to_remove = [name for name in WORKER_ATTRIBUTES if values.get(name) is None]

    names = {f"#{n}": n for n in [*to_set, *to_remove, "created_at"]}
    expression_values = {f":{n}": v for n, v in to_set.items()}
    expression_values[":now"] = to_set["processed_at"]
    expression_values[":version"] = PROCESSOR_VERSION

    update = "SET " + ", ".join(
        [f"#{n} = :{n}" for n in to_set] + ["#created_at = if_not_exists(#created_at, :now)"]
    )
    if to_remove:
        update += " REMOVE " + ", ".join(f"#{n}" for n in to_remove)

    trip_key = {"pk": key["pk"], "sk": f"TRIP#{attributes['trip_id']}"}
    transact_items = [
        {
            "ConditionCheck": {
                "TableName": table.name,
                "Key": trip_key,
                "ConditionExpression": "attribute_exists(pk)",
            }
        },
        {
            "Update": {
                "TableName": table.name,
                "Key": key,
                "UpdateExpression": update,
                # Proceed unless this exact file was already processed
                # by this version.
                "ConditionExpression": (
                    "attribute_not_exists(#source_etag) OR #source_etag <> :source_etag"
                    " OR #processor_version < :version"
                ),
                "ExpressionAttributeNames": names,
                "ExpressionAttributeValues": expression_values,
            }
        },
    ]

    client = table.meta.client  # the resource's client still converts Python types
    for attempt in range(1, CONFLICT_ATTEMPTS + 1):
        try:
            client.transact_write_items(TransactItems=transact_items)
            return SAVED
        except ClientError as error:
            if error.response["Error"]["Code"] != "TransactionCanceledException":
                raise
            # One reason per item, in order: [trip check, photo update].
            reasons = [r.get("Code") for r in error.response.get("CancellationReasons", [])]
            if reasons[:1] == ["ConditionalCheckFailed"]:
                return TRIP_GONE
            if reasons[1:2] == ["ConditionalCheckFailed"]:
                return DUPLICATE
            if "TransactionConflict" not in reasons or attempt == CONFLICT_ATTEMPTS:
                raise  # SQS retries the message later (bug 004: that took 6 minutes)
            # Bug 004: photos of the same trip saved at the same moment all
            # check the same TRIP item, and DynamoDB cancels colliding
            # transactions. The collision lasts milliseconds, so retry now,
            # after an exponentially growing, randomised ("jittered") pause
            # that spreads the colliding writers apart.
            _sleep(random.uniform(0, CONFLICT_BASE_DELAY * 2**attempt))
    raise AssertionError("unreachable")


def _to_dynamo(value):
    # boto3's DynamoDB resource does not accept float (it could lose
    # precision silently), so numbers go in as Decimal.
    if isinstance(value, float):
        return Decimal(str(value))
    return value
