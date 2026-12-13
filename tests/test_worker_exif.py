import io

from PIL import Image
from PIL.TiffImagePlugin import IFDRational

from tests.conftest import make_jpeg
from worker.exif import read_metadata


def metadata(data: bytes):
    return read_metadata(Image.open(io.BytesIO(data)))


def test_reads_time_offset_and_gps():
    meta = metadata(make_jpeg(gps=(38.7223, -9.1393)))

    assert meta.taken_at == "2026-07-14T18:30:00"
    assert meta.taken_date == "2026-07-14"
    assert meta.utc_offset == "+01:00"
    assert abs(meta.lat - 38.7223) < 1e-4
    assert abs(meta.lon - -9.1393) < 1e-4  # "W" makes longitude negative


def test_southern_hemisphere_is_negative():
    meta = metadata(make_jpeg(gps=(-33.8688, 151.2093)))  # Sydney

    assert meta.lat < 0 and meta.lon > 0


def test_photo_without_gps_has_no_location():
    meta = metadata(make_jpeg(gps=None))

    assert not meta.has_location
    assert meta.taken_at == "2026-07-14T18:30:00"


def test_null_island_is_treated_as_no_gps():
    meta = metadata(make_jpeg(gps=(0.0, 0.0)))

    assert not meta.has_location


def test_broken_values_become_none_not_errors():
    meta = metadata(make_jpeg(taken="not a date", offset="1h", gps=None))

    assert meta.taken_at is None and meta.utc_offset is None


def test_zero_denominator_in_gps_is_ignored():
    image = Image.new("RGB", (10, 10))
    exif = Image.Exif()
    gps = exif.get_ifd(0x8825)
    gps[1], gps[3] = "N", "E"
    gps[2] = (IFDRational(1, 0), IFDRational(0), IFDRational(0))
    gps[4] = (IFDRational(9), IFDRational(0), IFDRational(0))
    out = io.BytesIO()
    image.save(out, "JPEG", exif=exif)

    assert not metadata(out.getvalue()).has_location


def test_image_without_any_exif():
    out = io.BytesIO()
    Image.new("RGB", (10, 10)).save(out, "PNG")

    meta = metadata(out.getvalue())

    assert meta.taken_at is None and not meta.has_location
