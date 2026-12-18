"""Process one uploaded photo: the worker's core logic, free of SQS details.

Outcomes:
    processed  thumbnails written, item saved
    duplicate  this file was already processed (at-least-once delivery)
    rejected   not a valid image: recorded as rejected, original quarantined
    gone       the original no longer exists (user deleted it before we ran)
    trip_gone  the trip was deleted while we worked: our output is removed
    ignored    the key is not an upload key (nothing to do)

Permanent problems (bad file) return an outcome; temporary ones (S3 or
DynamoDB errors) raise, so SQS retries the message and, after the retry
limit, moves it to the dead-letter queue for a human to look at.
"""

from botocore.exceptions import ClientError

from worker import geocode, store
from worker.exif import read_metadata
from worker.images import InvalidImage, make_thumbnails, open_image
from worker.keys import THUMB_SIZES, InvalidKey, parse_upload_key

MAX_ORIGINAL_BYTES = 20 * 1024 * 1024  # same limit as the presigned upload policy
THUMB_CACHE_CONTROL = "private, max-age=31536000, immutable"  # thumbnail keys never change


def process_upload(s3, table, bucket: str, key: str, etag: str | None = None) -> str:
    try:
        upload = parse_upload_key(key)
    except InvalidKey:
        return "ignored"
    item_key = store.photo_key(upload.user_id, upload.trip_id, upload.photo_id)

    if etag and store.already_processed(table, item_key, etag):
        return "duplicate"

    try:
        obj = s3.get_object(Bucket=bucket, Key=key)
    except ClientError as error:
        if error.response["Error"]["Code"] in ("NoSuchKey", "404"):
            return "gone"
        raise
    etag = obj["ETag"].strip('"')
    base = {"photo_id": upload.photo_id, "trip_id": upload.trip_id, "original_key": key}

    try:
        if obj["ContentLength"] > MAX_ORIGINAL_BYTES:
            raise InvalidImage("file too large")
        image = open_image(obj["Body"].read(), max_side=max(THUMB_SIZES.values()))
    except InvalidImage as error:
        result = store.save_result(
            table, item_key, {**base, "status": "rejected", "reject_reason": str(error)}, etag
        )
        if result != store.TRIP_GONE:
            # Move the file out of uploads/ into quarantine instead of
            # deleting it. A wrong rejection (bug 005: real MPO photos) must
            # not lose the user's photo: within 7 days it can be copied back
            # to uploads/ and reprocessed. Then an S3 lifecycle rule deletes it.
            source = {"Bucket": bucket, "Key": key}
            s3.copy_object(Bucket=bucket, Key=upload.quarantine, CopySource=source)
        s3.delete_object(Bucket=bucket, Key=key)
        return "rejected"

    meta = read_metadata(image)
    place = geocode.lookup(meta.lat, meta.lon) if meta.has_location else None

    thumb_keys, thumb_dims = {}, {}
    for size, (data, dims) in make_thumbnails(image, THUMB_SIZES).items():
        thumb_keys[size], thumb_dims[size] = upload.thumb(size), dims
        s3.put_object(
            Bucket=bucket,
            Key=thumb_keys[size],
            Body=data,
            ContentType="image/jpeg",
            CacheControl=THUMB_CACHE_CONTROL,
        )

    attributes = {
        **base,
        "status": "processed",
        "thumb_sm_key": thumb_keys["sm"],
        "thumb_md_key": thumb_keys["md"],
        # Size of the md thumbnail: lets the page reserve space before it loads.
        "width": thumb_dims["md"][0],
        "height": thumb_dims["md"][1],
        "taken_at": meta.taken_at,
        "taken_date": meta.taken_date,
        "utc_offset": meta.utc_offset,
        "lat": meta.lat,
        "lon": meta.lon,
        "place": place.place if place else None,
        "city": place.city if place else None,
        "country": place.country if place else None,
        "country_code": place.country_code if place else None,
    }
    result = store.save_result(table, item_key, attributes, etag)
    if result == store.TRIP_GONE:
        # The delete already ran; remove what we just wrote so nothing is left.
        s3.delete_object(Bucket=bucket, Key=key)
        for thumb_key in thumb_keys.values():
            s3.delete_object(Bucket=bucket, Key=thumb_key)
        return "trip_gone"
    return "processed" if result == store.SAVED else "duplicate"
