"""Reprocess existing photos after the worker changed (a new PROCESSOR_VERSION).

How: each original in uploads/ is copied onto itself inside S3 (no download,
content unchanged). S3 sends a fresh "object created" event, the worker
processes the photo again, and because its PROCESSOR_VERSION is higher than
the one stored, the new result replaces the old one. Only the worker's own
attributes change: anything the API stored on the photo is kept.

Deploy the new worker first, or it will skip every photo as a duplicate.

Usage (from the repo root):
    python scripts/reprocess_photos.py --dry-run          # list what would be reprocessed
    python scripts/reprocess_photos.py                    # all photos
    python scripts/reprocess_photos.py --user USER_ID     # one user's photos
"""

import argparse
import os
import subprocess
import time
from pathlib import Path

import boto3

ROOT = Path(__file__).resolve().parent.parent


def terraform_output(name: str) -> str:
    return subprocess.run(
        ["terraform", "output", "-raw", name],
        cwd=ROOT / "infra",
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--user", help="only this user id (the Cognito sub)")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--profile", default=os.environ.get("POSTMARK_PROFILE", "postmark") or None)
    args = parser.parse_args()

    session = boto3.Session(profile_name=args.profile, region_name="eu-north-1")
    s3 = session.client("s3")
    bucket = terraform_output("photos_bucket")
    prefix = f"uploads/{args.user}/" if args.user else "uploads/"

    keys = []
    for page in s3.get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=prefix):
        keys += [obj["Key"] for obj in page.get("Contents", [])]
    print(f"{len(keys)} originals under {prefix}")
    if args.dry_run or not keys:
        return

    stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    for key in keys:
        head = s3.head_object(Bucket=bucket, Key=key)
        # Copying an object onto itself is only allowed when something
        # changes: replacing its metadata (with the reprocess time) does.
        s3.copy_object(
            Bucket=bucket,
            Key=key,
            CopySource={"Bucket": bucket, "Key": key},
            MetadataDirective="REPLACE",
            ContentType=head["ContentType"],
            Metadata={**head.get("Metadata", {}), "reprocessed-at": stamp},
        )
    print(f"queued {len(keys)} photos for reprocessing (watch the worker log or the trip page)")


if __name__ == "__main__":
    main()
