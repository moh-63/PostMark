"""The worker's guarantees, tested against fake AWS (moto)."""

import pytest

from tests.conftest import BUCKET, PHOTO, TRIP, UPLOAD_KEY, USER, make_jpeg
from worker import store
from worker.process import process_upload

ITEM_KEY = store.photo_key(USER, TRIP, PHOTO)


def upload(s3, data: bytes, key: str = UPLOAD_KEY) -> str:
    return s3.put_object(Bucket=BUCKET, Key=key, Body=data)["ETag"].strip('"')


def item(table) -> dict:
    return table.get_item(Key=ITEM_KEY)["Item"]


def test_processes_a_photo_end_to_end(aws):
    s3, table = aws
    etag = upload(s3, make_jpeg())

    assert process_upload(s3, table, BUCKET, UPLOAD_KEY, etag) == "processed"

    saved = item(table)
    assert saved["status"] == "processed"
    assert saved["city"] == "Lisbon" and saved["country_code"] == "PT"
    assert saved["taken_date"] == "2026-07-14"
    assert saved["source_etag"] == etag
    for size in ("sm", "md"):
        thumb = s3.get_object(Bucket=BUCKET, Key=saved[f"thumb_{size}_key"])
        assert thumb["ContentType"] == "image/jpeg"


def test_same_message_twice_is_harmless(aws):
    s3, table = aws
    etag = upload(s3, make_jpeg())
    process_upload(s3, table, BUCKET, UPLOAD_KEY, etag)
    first = item(table)

    assert process_upload(s3, table, BUCKET, UPLOAD_KEY, etag) == "duplicate"
    assert item(table) == first  # nothing rewritten, not even processed_at


def test_duplicate_racing_past_the_early_check_is_stopped_by_the_condition(aws):
    # Two copies of a message run at the same time: both pass already_processed
    # before either writes. The conditional write must still stop the second.
    s3, table = aws
    upload(s3, make_jpeg())
    assert process_upload(s3, table, BUCKET, UPLOAD_KEY, etag=None) == "processed"

    assert process_upload(s3, table, BUCKET, UPLOAD_KEY, etag=None) == "duplicate"


def test_note_survives_reprocessing(aws, monkeypatch):
    s3, table = aws
    etag = upload(s3, make_jpeg())
    process_upload(s3, table, BUCKET, UPLOAD_KEY, etag)
    # The API owns the note; simulate the user writing one.
    table.update_item(
        Key=ITEM_KEY,
        UpdateExpression="SET note = :n",
        ExpressionAttributeValues={":n": "Sunset at the miradouro"},
    )

    # A new worker version reprocesses every photo.
    monkeypatch.setattr(store, "PROCESSOR_VERSION", store.PROCESSOR_VERSION + 1)
    assert process_upload(s3, table, BUCKET, UPLOAD_KEY, etag) == "processed"

    assert item(table)["note"] == "Sunset at the miradouro"
    assert item(table)["processor_version"] == store.PROCESSOR_VERSION


def test_reprocessing_removes_values_that_no_longer_apply(aws, monkeypatch):
    s3, table = aws
    upload(s3, make_jpeg())
    process_upload(s3, table, BUCKET, UPLOAD_KEY)
    # The same key now holds a photo with no GPS (e.g. replaced original).
    etag = upload(s3, make_jpeg(gps=None))

    assert process_upload(s3, table, BUCKET, UPLOAD_KEY, etag) == "processed"
    assert "city" not in item(table) and "lat" not in item(table)


def test_photo_without_gps_is_processed_without_a_place(aws):
    s3, table = aws
    upload(s3, make_jpeg(gps=None))

    assert process_upload(s3, table, BUCKET, UPLOAD_KEY) == "processed"
    assert "city" not in item(table)
    assert item(table)["taken_date"] == "2026-07-14"


def test_invalid_file_is_rejected_and_quarantined_not_deleted(aws):
    s3, table = aws
    upload(s3, b"%PDF-1.7 not a photo")

    assert process_upload(s3, table, BUCKET, UPLOAD_KEY) == "rejected"
    assert item(table)["status"] == "rejected"
    assert "Contents" not in s3.list_objects_v2(Bucket=BUCKET, Prefix="uploads/")
    quarantined = s3.list_objects_v2(Bucket=BUCKET, Prefix="rejected/")["Contents"]
    assert [o["Key"] for o in quarantined] == [UPLOAD_KEY.replace("uploads/", "rejected/", 1)]


def test_phone_photo_saved_as_mpo_is_processed(aws):
    # Bug 005: many phones save JPEGs as MPO (with a depth map); version 1
    # rejected all of them as "format not allowed: MPO".
    s3, table = aws
    upload(s3, make_jpeg(fmt="MPO"))

    assert process_upload(s3, table, BUCKET, UPLOAD_KEY) == "processed"
    assert item(table)["city"] == "Lisbon"


def test_wrongly_rejected_photo_can_be_reprocessed_from_quarantine(aws, monkeypatch):
    # Recovery path for bug 005: an older worker rejected the photo; after the
    # fix (new PROCESSOR_VERSION) it is copied back to uploads/ and processed.
    s3, table = aws
    monkeypatch.setattr("worker.images.ALLOWED_FORMATS", {"JPEG", "PNG", "HEIF"})  # old rules
    etag = upload(s3, make_jpeg(fmt="MPO"))
    assert process_upload(s3, table, BUCKET, UPLOAD_KEY, etag) == "rejected"

    monkeypatch.undo()
    monkeypatch.setattr(store, "PROCESSOR_VERSION", store.PROCESSOR_VERSION + 1)
    quarantine = UPLOAD_KEY.replace("uploads/", "rejected/", 1)
    s3.copy_object(Bucket=BUCKET, Key=UPLOAD_KEY, CopySource={"Bucket": BUCKET, "Key": quarantine})

    assert process_upload(s3, table, BUCKET, UPLOAD_KEY, etag) == "processed"
    assert item(table)["status"] == "processed" and "reject_reason" not in item(table)


def test_original_deleted_before_processing_is_skipped(aws):
    s3, table = aws

    assert process_upload(s3, table, BUCKET, UPLOAD_KEY, etag="abc") == "gone"
    assert "Item" not in table.get_item(Key=ITEM_KEY)


def test_non_upload_keys_are_ignored(aws):
    s3, table = aws

    assert process_upload(s3, table, BUCKET, "thumbs/u/t/p/sm.jpg") == "ignored"


def test_aws_errors_are_raised_so_sqs_retries(aws):
    s3, table = aws
    upload(s3, make_jpeg())

    with pytest.raises(Exception, match="NoSuchBucket"):
        process_upload(s3, table, "bucket-that-does-not-exist", UPLOAD_KEY)


def test_worker_cannot_write_api_attributes(aws):
    _, table = aws

    with pytest.raises(ValueError, match="note"):
        store.save_result(table, ITEM_KEY, {"note": "overwritten!"}, "etag")


def test_iphone_heic_photo_is_processed(aws):
    s3, table = aws
    key = UPLOAD_KEY.replace(".jpg", ".heic")
    s3.put_object(Bucket=BUCKET, Key=key, Body=make_jpeg(fmt="HEIF"))

    assert process_upload(s3, table, BUCKET, key) == "processed"
    assert item(table)["city"] == "Lisbon"


def test_photo_of_a_trip_deleted_during_processing_leaves_nothing_behind(aws):
    s3, table = aws
    upload(s3, make_jpeg())
    # The user deletes the trip while the worker is still busy with the photo.
    table.delete_item(Key={"pk": f"USER#{USER}", "sk": f"TRIP#{TRIP}"})

    assert process_upload(s3, table, BUCKET, UPLOAD_KEY) == "trip_gone"
    assert "Item" not in table.get_item(Key=ITEM_KEY)
    assert "Contents" not in s3.list_objects_v2(Bucket=BUCKET)
