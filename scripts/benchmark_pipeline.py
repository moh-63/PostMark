"""Load test for the deployed processing pipeline.

Uploads N realistic 12 MP phone photos (half JPEG, half HEIC by default) to
the real photos bucket, waits until the worker has processed all of them,
and reports end-to-end time and per-photo worker time. Cleans up afterwards.

Usage (from the repo root, after `terraform apply`):
    python scripts/benchmark_pipeline.py --count 20
    python scripts/benchmark_pipeline.py --count 100 --burst

--burst pauses the queue -> worker trigger while uploading, then starts it, so
the timing measures how fast the workers drain a full queue, independent of
the upload speed of this machine's internet connection.

Reads bucket and table names from `terraform output`. Costs a few cents at
most: N Lambda runs, N S3 uploads, N DynamoDB writes.
"""

import argparse
import io
import json
import statistics
import subprocess
import sys
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import boto3
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import worker.images  # noqa: E402,F401  (registers HEIC support in Pillow)
from tests.conftest import _dms  # noqa: E402

USER = "bench-user"
CACHE = ROOT / "build" / "bench"
LOG_GROUP = "/aws/lambda/postmark-dev-worker"


def realistic_photo(fmt: str) -> bytes:
    """A 4032x3024 image with texture and detail, so it compresses like a real
    photo (a flat colour would decode unrealistically fast). Cached on disk."""
    path = CACHE / f"photo.{fmt.lower()}"
    if path.exists():
        return path.read_bytes()

    width, height = 4032, 3024
    noise = Image.effect_noise((width, height), 60).convert("RGB")
    image = Image.new("RGB", (width, height))
    draw = ImageDraw.Draw(image)
    for y in range(0, height, 8):  # a sky-to-ground gradient
        shade = int(255 * y / height)
        draw.rectangle([0, y, width, y + 8], fill=(shade, 180 - shade // 2, 255 - shade))
    for i in range(400):  # shapes = edges, like buildings and trees
        x, y = (i * 997) % width, (i * 613) % height
        draw.ellipse([x, y, x + 120, y + 90], fill=((i * 37) % 255, (i * 91) % 255, 90))
    image = Image.blend(image.filter(ImageFilter.GaussianBlur(1)), noise, 0.08)

    exif = Image.Exif()
    exif.get_ifd(0x8769)[0x9003] = "2026:07:14 18:30:00"
    gps = exif.get_ifd(0x8825)
    gps[1], gps[2], gps[3], gps[4] = "N", _dms(38.7223), "W", _dms(-9.1393)

    out = io.BytesIO()
    if fmt == "JPEG":
        image.save(out, "JPEG", quality=92, exif=exif)
    else:
        image.save(out, "HEIF", quality=50, exif=exif)
    CACHE.mkdir(parents=True, exist_ok=True)
    path.write_bytes(out.getvalue())
    return out.getvalue()


def set_trigger(lam, mapping: str, enabled: bool) -> None:
    """Pause or resume the SQS -> worker trigger, and wait until it settles."""
    lam.update_event_source_mapping(UUID=mapping, Enabled=enabled)
    target = "Enabled" if enabled else "Disabled"
    while lam.get_event_source_mapping(UUID=mapping)["State"] != target:
        time.sleep(1)


def terraform_output(name: str) -> str:
    result = subprocess.run(
        ["terraform", "output", "-raw", name],
        cwd=ROOT / "infra",
        capture_output=True,
        text=True,
        check=True,
    )
    return result.stdout.strip()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--count", type=int, default=20)
    parser.add_argument("--heic-share", type=float, default=0.5)
    parser.add_argument("--profile", default="postmark")
    parser.add_argument("--timeout", type=int, default=900)
    parser.add_argument("--burst", action="store_true", help="queue everything, then drain")
    parser.add_argument("--keep", action="store_true", help="do not delete the test data")
    args = parser.parse_args()

    session = boto3.Session(profile_name=args.profile, region_name="eu-north-1")
    s3, logs, lam = session.client("s3"), session.client("logs"), session.client("lambda")
    mapping = lam.list_event_source_mappings(FunctionName="postmark-dev-worker")[
        "EventSourceMappings"
    ][0]["UUID"]
    table = session.resource("dynamodb").Table(terraform_output("table_name"))
    bucket = terraform_output("photos_bucket")

    photos = {"jpg": realistic_photo("JPEG"), "heic": realistic_photo("HEIF")}
    n_heic = round(args.count * args.heic_share)
    exts = ["heic"] * n_heic + ["jpg"] * (args.count - n_heic)
    trip = f"bench-{time.strftime('%Y%m%d-%H%M%S')}"
    keys = [f"uploads/{USER}/{trip}/{uuid.uuid4()}.{ext}" for ext in exts]
    print(
        f"{args.count} photos ({n_heic} HEIC {len(photos['heic']) / 1e6:.1f} MB, "
        f"{args.count - n_heic} JPEG {len(photos['jpg']) / 1e6:.1f} MB), trip {trip}"
    )

    # The worker only saves photos of trips that exist (see worker/store.py).
    trip_key = {"pk": f"USER#{USER}", "sk": f"TRIP#{trip}"}
    table.put_item(Item={**trip_key, "trip_id": trip, "name": "benchmark", "created_at": trip})

    if args.burst:
        set_trigger(lam, mapping, enabled=False)
    try:
        # Upload in parallel, like the browser does.
        started = time.time()
        with ThreadPoolExecutor(max_workers=8) as pool:
            list(
                pool.map(
                    lambda key: s3.put_object(
                        Bucket=bucket, Key=key, Body=photos[key.rsplit(".", 1)[1]]
                    ),
                    keys,
                )
            )
        uploaded = time.time()
        print(f"uploaded in {uploaded - started:.1f} s, waiting for the worker...")
        if args.burst:
            time.sleep(5)  # let every S3 event reach the queue
    finally:
        # Never leave the real pipeline paused, even if an upload failed.
        if args.burst:
            set_trigger(lam, mapping, enabled=True)
    if args.burst:
        started = uploaded = time.time()  # from here on, time only the draining

    # Poll until every photo has an item with a final status.
    done = 0
    while time.time() - started < args.timeout:
        items = table.query(
            KeyConditionExpression="pk = :pk AND begins_with(sk, :sk)",
            ExpressionAttributeValues={":pk": f"USER#{USER}", ":sk": f"PHOTO#{trip}#"},
            ProjectionExpression="#s",
            ExpressionAttributeNames={"#s": "status"},
        )["Items"]
        done = sum(1 for item in items if item.get("status") in ("processed", "rejected"))
        if done == args.count:
            break
        time.sleep(1)
    finished = time.time()

    print(f"\nprocessed {done}/{args.count}")
    if args.burst:
        elapsed = finished - started
        print(f"queue drained in {elapsed:.1f} s ({done / elapsed:.1f} photos/s)")
    else:
        print(f"end to end (first upload -> last processed): {finished - started:.1f} s")
        print(f"after upload finished:                        {finished - uploaded:.1f} s")

    # Per-photo worker time from the structured logs. Logs can lag a few seconds.
    time.sleep(10)
    durations = {"jpg": [], "heic": []}
    cold_starts = 0
    paginator = logs.get_paginator("filter_log_events")
    for page in paginator.paginate(logGroupName=LOG_GROUP, startTime=int(started * 1000)):
        for event in page["events"]:
            try:
                message = json.loads(event["message"])
            except json.JSONDecodeError:
                continue
            if message.get("type") == "platform.initStart":
                cold_starts += 1
            if trip in message.get("s3_key", "") and "duration_ms" in message:
                durations[message["s3_key"].rsplit(".", 1)[1]].append(message["duration_ms"])

    print(f"cold starts (new worker containers): {cold_starts}")
    for ext, values in durations.items():
        if values:
            values.sort()
            p95 = values[min(len(values) - 1, int(len(values) * 0.95))]
            print(
                f"{ext:>4} per photo: median {statistics.median(values):.0f} ms, "
                f"p95 {p95} ms, max {values[-1]} ms  (n={len(values)})"
            )

    if not args.keep:
        for key in keys:
            photo_id = key.rsplit("/", 1)[1].split(".")[0]
            s3.delete_object(Bucket=bucket, Key=key)
            for size in ("sm", "md"):
                s3.delete_object(Bucket=bucket, Key=f"thumbs/{USER}/{trip}/{photo_id}/{size}.jpg")
            table.delete_item(Key={"pk": f"USER#{USER}", "sk": f"PHOTO#{trip}#{photo_id}"})
        table.delete_item(Key=trip_key)
        print("test data deleted")


if __name__ == "__main__":
    main()
