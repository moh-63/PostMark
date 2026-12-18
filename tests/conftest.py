"""Shared test fixtures: fake AWS (moto) and photos with real EXIF data."""

import io

import boto3
import pytest
from moto import mock_aws
from PIL import Image
from PIL.TiffImagePlugin import IFDRational

REGION = "eu-north-1"
BUCKET = "test-photos"
TABLE = "test-table"
USER, TRIP, PHOTO = "user-1", "trip-1", "photo-1"
UPLOAD_KEY = f"uploads/{USER}/{TRIP}/{PHOTO}.jpg"


def _dms(value: float) -> tuple:
    value = abs(value)
    degrees = int(value)
    minutes = int((value - degrees) * 60)
    seconds = round(((value - degrees) * 60 - minutes) * 60 * 100)
    return (IFDRational(degrees), IFDRational(minutes), IFDRational(seconds, 100))


def make_jpeg(
    gps: tuple[float, float] | None = (38.7223, -9.1393),  # central Lisbon
    taken: str | None = "2026:07:14 18:30:00",
    offset: str | None = "+01:00",
    size: tuple[int, int] = (2000, 1500),
    orientation: int | None = None,
    fmt: str = "JPEG",
    mode: str = "RGB",
) -> bytes:
    """Build an image the way a phone would: pixels plus EXIF time and GPS."""
    image = Image.new(mode, size, "green" if mode == "RGB" else (0, 128, 0, 0))
    exif = Image.Exif()
    if orientation:
        exif[0x0112] = orientation
    exif_ifd = exif.get_ifd(0x8769)
    if taken:
        exif_ifd[0x9003] = taken
    if offset:
        exif_ifd[0x9011] = offset
    if gps:
        lat, lon = gps
        gps_ifd = exif.get_ifd(0x8825)
        gps_ifd[1] = "N" if lat >= 0 else "S"
        gps_ifd[2] = _dms(lat)
        gps_ifd[3] = "E" if lon >= 0 else "W"
        gps_ifd[4] = _dms(lon)
    out = io.BytesIO()
    if fmt == "MPO":
        # How many phones save photos: a JPEG plus embedded extra images
        # (here a small "depth map"). Pillow reports it as MPO (bug 005).
        # Built from an encoded JPEG: Pillow's MPO writer produces a broken
        # file when given a freshly built Exif object.
        jpeg = Image.open(io.BytesIO(make_jpeg(gps, taken, offset, size, orientation)))
        depth = Image.new("RGB", (64, 48), "gray")
        jpeg.save(out, "MPO", save_all=True, append_images=[depth], exif=jpeg.info["exif"])
    else:
        image.save(out, fmt, exif=exif)
    return out.getvalue()


@pytest.fixture
def aws(monkeypatch):
    """Fake S3 + DynamoDB with the same layout Terraform creates."""
    for name in ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"):
        monkeypatch.setenv(name, "testing")
    monkeypatch.setenv("AWS_DEFAULT_REGION", REGION)
    monkeypatch.setenv("TABLE_NAME", TABLE)
    monkeypatch.setenv("PHOTOS_BUCKET", BUCKET)

    with mock_aws():
        s3 = boto3.client("s3", region_name=REGION)
        s3.create_bucket(Bucket=BUCKET, CreateBucketConfiguration={"LocationConstraint": REGION})
        dynamodb = boto3.resource("dynamodb", region_name=REGION)
        table = dynamodb.create_table(
            TableName=TABLE,
            KeySchema=[
                {"AttributeName": "pk", "KeyType": "HASH"},
                {"AttributeName": "sk", "KeyType": "RANGE"},
            ],
            AttributeDefinitions=[
                {"AttributeName": "pk", "AttributeType": "S"},
                {"AttributeName": "sk", "AttributeType": "S"},
            ],
            BillingMode="PAY_PER_REQUEST",
        )
        # The worker only saves photos of trips that exist.
        table.put_item(Item={"pk": f"USER#{USER}", "sk": f"TRIP#{TRIP}", "trip_id": TRIP})
        yield s3, table
