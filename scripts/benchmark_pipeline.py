"""Load test for the deployed processing pipeline.

Uploads N realistic 12 MP phone photos (half JPEG, half HEIC by default) to
the real photos bucket, waits until the worker has processed all of them,
and reports end-to-end time and per-photo worker time. Cleans up afterwards.

Usage (from the repo root, after `terraform apply`):
    python scripts/benchmark_pipeline.py --count 20
    python scripts/benchmark_pipeline.py --count 100 --burst

--burst first uploads every photo to a staging prefix that does not trigger
processing, then copies them all into uploads/ at once with server-side S3
copies (a couple of seconds). The timing then measures how fast the workers
drain a full queue, independent of this machine's upload speed.

(An earlier version paused the SQS trigger instead. Measured on 18 Dec: the
trigger kept processing for a while after AWS reported it as "Disabled", so
that method could time almost nothing. Staging + copy needs no pausing.)

Reads bucket and table names from `terraform output`. Costs a few cents at
most: N Lambda runs, N S3 uploads, N DynamoDB writes.
"""

import argparse
import io
import json
import os
import statistics
import subprocess
import sys
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import boto3
from botocore.config import Config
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


def cleanup(s3, table, bucket: str, trip: str) -> None:
    for prefix in ("uploads", "thumbs", "rejected", "bench-staging"):
        paginator = s3.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=bucket, Prefix=f"{prefix}/{USER}/{trip}/"):
            objects = [{"Key": o["Key"]} for o in page.get("Contents", [])]
            if objects:
                s3.delete_objects(Bucket=bucket, Delete={"Objects": objects, "Quiet": True})
    items = table.query(
        KeyConditionExpression="pk = :pk",
        ExpressionAttributeValues={":pk": f"USER#{USER}"},
        ProjectionExpression="pk, sk",
    )["Items"]
    with table.batch_writer() as batch:
        for item in items:
            if trip in item["sk"]:
                batch.delete_item(Key=item)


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
    parser.add_argument("--profile", default=os.environ.get("POSTMARK_PROFILE", "postmark") or None)
    parser.add_argument("--timeout", type=int, default=900)
    parser.add_argument("--burst", action="store_true", help="queue everything, then drain")
    parser.add_argument("--keep", action="store_true", help="do not delete the test data")
    args = parser.parse_args()

    session = boto3.Session(profile_name=args.profile, region_name="eu-north-1")
    # Uploads from a home connection can stall: retry, and allow slow reads.
    patient = Config(retries={"max_attempts": 10, "mode": "standard"}, read_timeout=180)
    s3, logs = session.client("s3", config=patient), session.client("logs")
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

    try:
        # The worker only saves photos of trips that exist (see worker/store.py).
        trip_key = {"pk": f"USER#{USER}", "sk": f"TRIP#{trip}"}
        table.put_item(Item={**trip_key, "trip_id": trip, "name": "benchmark", "created_at": trip})

        def put(key: str, dest: str) -> None:
            s3.put_object(Bucket=bucket, Key=dest, Body=photos[key.rsplit(".", 1)[1]])

        staged = {key: key.replace("uploads/", "bench-staging/", 1) for key in keys}
        started = time.time()
        with ThreadPoolExecutor(max_workers=8) as pool:
            # Upload in parallel, like the browser does (to staging in burst mode).
            list(pool.map(lambda k: put(k, staged[k] if args.burst else k), keys))
        uploaded = time.time()
        print(f"uploaded in {uploaded - started:.1f} s")

        if args.burst:
            # Copy inside S3 (no data through this machine): every "object
            # created" event reaches the queue within a couple of seconds.
            started = time.time()
            with ThreadPoolExecutor(max_workers=32) as pool:
                list(
                    pool.map(
                        lambda k: s3.copy_object(
                            Bucket=bucket, Key=k, CopySource={"Bucket": bucket, "Key": staged[k]}
                        ),
                        keys,
                    )
                )
            uploaded = time.time()
            print(f"all {len(keys)} copied into uploads/ in {uploaded - started:.1f} s")
        print("waiting for the worker...")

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
            print(f"burst processed in {elapsed:.1f} s ({done / elapsed:.1f} photos/s)")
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
    finally:
        # Always clean up, even after a crash or a network timeout: delete by
        # prefix, so half-finished runs leave nothing behind either.
        if not args.keep:
            cleanup(s3, table, bucket, trip)
            print("test data deleted")


if __name__ == "__main__":
    main()
