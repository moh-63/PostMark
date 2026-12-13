"""Open untrusted uploads safely and make thumbnails.

Uploaded files are untrusted: the content type the browser claimed means
nothing, so the real format is checked from the file's bytes, and image size
is capped before decoding (a tiny "decompression bomb" file can claim to be
100,000 x 100,000 pixels and exhaust memory).
"""

import io

from PIL import Image, ImageOps, UnidentifiedImageError
from pillow_heif import register_heif_opener

register_heif_opener()  # lets Image.open read iPhone HEIC files

ALLOWED_FORMATS = {"JPEG", "PNG", "HEIF"}
MAX_PIXELS = 100_000_000  # 100 MP: above any normal phone mode
THUMB_QUALITY = 82

# Pillow raises DecompressionBombError above 2x this value; we check our own
# limit explicitly too, so the rule is visible here.
Image.MAX_IMAGE_PIXELS = MAX_PIXELS


class InvalidImage(ValueError):
    """The upload is not an image we accept. Retrying will not help."""


def open_image(data: bytes) -> Image.Image:
    try:
        image = Image.open(io.BytesIO(data))
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError) as error:
        raise InvalidImage(f"not a readable image: {type(error).__name__}") from error

    if image.format not in ALLOWED_FORMATS:
        raise InvalidImage(f"format not allowed: {image.format}")
    width, height = image.size
    if width * height > MAX_PIXELS:
        raise InvalidImage(f"image too large: {width}x{height}")

    # Decode now (not lazily later) so truncated or corrupt files fail here,
    # as a clear InvalidImage, instead of somewhere inside thumbnail code.
    try:
        image.load()
    except (OSError, SyntaxError, ValueError) as error:
        raise InvalidImage(f"corrupt image: {type(error).__name__}") from error
    return image


def make_thumbnail(image: Image.Image, max_side: int) -> tuple[bytes, tuple[int, int]]:
    """Return JPEG bytes no larger than max_side, plus the final size.

    The thumbnail is written WITHOUT EXIF, so it never carries GPS: thumbnails
    are what the browser receives, and location is private.
    """
    # Phones often store photos sideways with an "orientation" tag; apply it
    # to the pixels so the thumbnail is upright even without EXIF.
    thumb = ImageOps.exif_transpose(image)
    thumb = _to_rgb(thumb)
    thumb.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)

    out = io.BytesIO()
    thumb.save(out, "JPEG", quality=THUMB_QUALITY, optimize=True, progressive=True)
    return out.getvalue(), thumb.size


def _to_rgb(image: Image.Image) -> Image.Image:
    # JPEG has no transparency: put transparent PNGs on white, not black.
    if image.mode in ("RGBA", "LA", "P"):
        image = image.convert("RGBA")
        background = Image.new("RGB", image.size, "white")
        background.paste(image, mask=image.getchannel("A"))
        return background
    return image.convert("RGB")
