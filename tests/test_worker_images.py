import io
import struct
import zlib

import pytest
from PIL import Image

from tests.conftest import make_jpeg
from worker.images import InvalidImage, make_thumbnail, open_image


def test_rejects_a_file_that_is_not_an_image():
    with pytest.raises(InvalidImage):
        open_image(b"%PDF-1.7 pretending to be a photo")


def test_rejects_a_format_we_do_not_accept():
    out = io.BytesIO()
    Image.new("RGB", (10, 10)).save(out, "GIF")

    with pytest.raises(InvalidImage, match="GIF"):
        open_image(out.getvalue())


def test_rejects_a_truncated_jpeg():
    data = make_jpeg()

    with pytest.raises(InvalidImage):
        open_image(data[: len(data) // 2])


def test_rejects_a_decompression_bomb():
    # A valid 1x1 PNG whose header claims 50,000 x 50,000 pixels (2.5 GP).
    out = io.BytesIO()
    Image.new("RGB", (1, 1)).save(out, "PNG")
    data = bytearray(out.getvalue())
    ihdr = struct.pack(">II", 50_000, 50_000) + bytes(data[24:29])
    data[16:29] = ihdr
    data[29:33] = struct.pack(">I", zlib.crc32(b"IHDR" + ihdr))

    with pytest.raises(InvalidImage):
        open_image(bytes(data))


def test_thumbnail_fits_the_size_and_keeps_aspect_ratio():
    _, size = make_thumbnail(open_image(make_jpeg(size=(4000, 3000))), 400)

    assert size == (400, 300)


def test_thumbnail_carries_no_exif_so_no_gps():
    data, _ = make_thumbnail(open_image(make_jpeg()), 400)

    assert len(Image.open(io.BytesIO(data)).getexif()) == 0


def test_thumbnail_is_rotated_upright():
    # Orientation 6 = the camera was held sideways; stored pixels are landscape.
    _, size = make_thumbnail(open_image(make_jpeg(size=(400, 300), orientation=6)), 400)

    assert size == (300, 400)


def test_transparent_png_gets_a_white_background():
    data, _ = make_thumbnail(open_image(make_jpeg(fmt="PNG", mode="RGBA", gps=None)), 50)

    assert Image.open(io.BytesIO(data)).getpixel((5, 5)) > (240, 240, 240)
