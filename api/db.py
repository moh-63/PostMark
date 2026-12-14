"""DynamoDB access for the API. Every function takes the user id first and
every key starts with USER#{user_id}: a user can only ever reach their own
items, because there is no code path that reads another partition.

Item types under pk = USER#{user_id}:
    TRIP#{trip_id}                  trip (written here)
    PHOTO#{trip_id}#{photo_id}      photo (written by the worker; note by the API)
    QUOTA#{yyyy-mm-dd}              daily upload counter, expires via TTL
"""

import time
from datetime import UTC, date, datetime, timedelta

from boto3.dynamodb.conditions import Key
from botocore.exceptions import ClientError

DAILY_UPLOAD_LIMIT = 500  # per user; caps storage and processing cost


def _pk(user_id: str) -> str:
    return f"USER#{user_id}"


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def query_all(table, user_id: str, prefix: str = "") -> list[dict]:
    """Every item of this user (optionally under a sort-key prefix), all pages."""
    condition = Key("pk").eq(_pk(user_id))
    if prefix:
        condition &= Key("sk").begins_with(prefix)
    items, kwargs = [], {"KeyConditionExpression": condition}
    while True:
        page = table.query(**kwargs)
        items.extend(page["Items"])
        if "LastEvaluatedKey" not in page:
            return items
        kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]


# --- Trips --------------------------------------------------------------------


def create_trip(table, user_id: str, trip_id: str, name: str, start, end) -> dict:
    item = {
        "pk": _pk(user_id),
        "sk": f"TRIP#{trip_id}",
        "trip_id": trip_id,
        "name": name,
        "created_at": _now(),
    }
    if start:
        item["start_date"] = start.isoformat()
    if end:
        item["end_date"] = end.isoformat()
    table.put_item(Item=item, ConditionExpression="attribute_not_exists(pk)")
    return item


def get_trip(table, user_id: str, trip_id: str) -> dict | None:
    return table.get_item(Key={"pk": _pk(user_id), "sk": f"TRIP#{trip_id}"}).get("Item")


class DateOrderError(ValueError):
    """The change would leave the trip ending before it starts."""


def update_trip(table, user_id: str, trip_id: str, changes: dict) -> dict | None:
    """SET the given fields (None removes one). Returns None if no such trip.

    Raises DateOrderError if a new date would land on the wrong side of the
    date already saved (bug 002, docs/bugs/002-trip-dates-patch-validation.md).
    The request model can only compare the dates inside one request; this
    compares against the stored ones, inside the same atomic write, so two
    requests at the same time cannot slip past each other.
    """
    sets = {k: (v.isoformat() if isinstance(v, date) else v) for k, v in changes.items()}
    names = {f"#{k}": k for k in sets}
    values = {f":{k}": v for k, v in sets.items() if v is not None}
    parts = []
    if values:
        parts.append("SET " + ", ".join(f"#{k} = :{k}" for k, v in sets.items() if v is not None))
    removes = [f"#{k}" for k, v in sets.items() if v is None]
    if removes:
        parts.append("REMOVE " + ", ".join(removes))
    if not parts:
        return get_trip(table, user_id, trip_id)

    # ISO dates (YYYY-MM-DD) sort as text in date order, so DynamoDB can
    # compare them directly. If both dates are in the request, the request
    # model has already checked them against each other.
    conditions = ["attribute_exists(pk)"]
    new_start, new_end = sets.get("start_date"), sets.get("end_date")
    if new_end and "start_date" not in sets:
        names["#start_date"] = "start_date"
        conditions.append("(attribute_not_exists(#start_date) OR #start_date <= :end_date)")
    if new_start and "end_date" not in sets:
        names["#end_date"] = "end_date"
        conditions.append("(attribute_not_exists(#end_date) OR #end_date >= :start_date)")

    try:
        return table.update_item(
            Key={"pk": _pk(user_id), "sk": f"TRIP#{trip_id}"},
            UpdateExpression=" ".join(parts),
            ConditionExpression=" AND ".join(conditions),
            ExpressionAttributeNames=names,
            **({"ExpressionAttributeValues": values} if values else {}),
            ReturnValues="ALL_NEW",
            # On failure, DynamoDB returns the stored item (if any): this
            # tells "no such trip" apart from "dates out of order" without
            # a second read.
            ReturnValuesOnConditionCheckFailure="ALL_OLD",
        )["Attributes"]
    except ClientError as error:
        if error.response["Error"]["Code"] != "ConditionalCheckFailedException":
            raise
        if "Item" not in error.response:
            return None
        raise DateOrderError("the trip ends before it starts") from None


def delete_items(table, keys: list[dict]) -> None:
    with table.batch_writer() as batch:  # sends 25 deletes per request
        for key in keys:
            batch.delete_item(Key={"pk": key["pk"], "sk": key["sk"]})


# --- Photos -------------------------------------------------------------------


def photo_sk(trip_id: str, photo_id: str) -> str:
    return f"PHOTO#{trip_id}#{photo_id}"


def get_photo(table, user_id: str, trip_id: str, photo_id: str) -> dict | None:
    key = {"pk": _pk(user_id), "sk": photo_sk(trip_id, photo_id)}
    return table.get_item(Key=key).get("Item")


# --- Upload quota -------------------------------------------------------------


def take_upload_quota(table, user_id: str, count: int) -> bool:
    """Atomically add `count` to today's counter, unless it would pass the limit.

    One conditional UpdateItem: two parallel requests cannot both slip under
    the limit, because DynamoDB checks and increments in a single step.
    """
    today = datetime.now(UTC).date()
    try:
        table.update_item(
            Key={"pk": _pk(user_id), "sk": f"QUOTA#{today.isoformat()}"},
            UpdateExpression="ADD uploads :n SET expires_at = :ttl",
            ConditionExpression="attribute_not_exists(uploads) OR uploads <= :room",
            ExpressionAttributeValues={
                ":n": count,
                ":room": DAILY_UPLOAD_LIMIT - count,
                # DynamoDB TTL deletes the counter a few days later, for free.
                ":ttl": int(time.time() + timedelta(days=3).total_seconds()),
            },
        )
    except ClientError as error:
        if error.response["Error"]["Code"] == "ConditionalCheckFailedException":
            return False
        raise
    return True
