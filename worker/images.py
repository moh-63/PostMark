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

# MPO ("Multi-Picture Object") is a JPEG with extra embedded images (depth
# map, preview); many phones save photos this way. Pillow reports it as "MPO"
# and opens the main picture. Leaving it out rejected real photos (bug 005).
ALLOWED_FORMATS = {"JPEG", "MPO", "PNG", "HEIF"}
MAX_PIXELS = 100_000_000  # 100 MP: above any normal phone mode
THUMB_QUALITY = 82

# Pillow raises DecompressionBombError above 2x this value; we check our own
# limit explicitly too, so the rule is visible here.
Image.MAX_IMAGE_PIXELS = MAX_PIXELS


class InvalidImage(ValueError):
    """The upload is not an image we accept. Retrying will not help."""


def open_image(data: bytes, max_side: int | None = None) -> Image.Image:
    """Open and fully decode an upload, or raise InvalidImage.

    max_side: the largest size we will need. For JPEGs the decoder can then
    skip detail we would throw away anyway (see below).
    """
    try:
        image = Image.open(io.BytesIO(data))
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError) as error:
        raise InvalidImage(f"not a readable image: {type(error).__name__}") from error

    if image.format not in ALLOWED_FORMATS:
        raise InvalidImage(f"format not allowed: {image.format}")
    width, height = image.size
    if width * height > MAX_PIXELS:
        raise InvalidImage(f"image too large: {width}x{height}")

    # JPEG can be decoded directly at 1/2, 1/4 or 1/8 scale (the DCT format
    # stores detail in layers). We only need max_side pixels, so a 12 MP
    # photo is decoded at ~3 MP: much less CPU and memory. HEIC and PNG
    # ignore this and decode at full size.
    if max_side and image.format == "JPEG":
        scale = max_side / max(width, height)
        if scale < 1:
            image.draft("RGB", (round(width * scale), round(height * scale)))

    # Decode now (not lazily later) so truncated or corrupt files fail here,
    # as a clear InvalidImage, instead of somewhere inside thumbnail code.
    try:
        image.load()
    except (OSError, SyntaxError, ValueError) as error:
        raise InvalidImage(f"corrupt image: {type(error).__name__}") from error
    return image


def make_thumbnails(image: Image.Image, sizes: dict[str, int]) -> dict:
    """Return {name: (jpeg_bytes, (width, height))} for each max side in sizes.

    The thumbnails are written WITHOUT EXIF, so they never carry GPS:
    thumbnails are what the browser receives, and location is private.
    """
    # Phones often store photos sideways with an "orientation" tag; apply it
    # to the pixels so the thumbnail is upright even without EXIF.
    thumb = _to_rgb(ImageOps.exif_transpose(image))

    results = {}
    # Largest first, each made from the previous one: resizing 1600 px down to
    # 400 px is far cheaper than resizing the full photo twice.
    for name, max_side in sorted(sizes.items(), key=lambda item: -item[1]):
        thumb = thumb.copy()
        thumb.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
        out = io.BytesIO()
        thumb.save(out, "JPEG", quality=THUMB_QUALITY, optimize=True, progressive=True)
        results[name] = (out.getvalue(), thumb.size)
    return results


def _to_rgb(image: Image.Image) -> Image.Image:
    # JPEG has no transparency: put transparent PNGs on white, not black.
    if image.mode in ("RGBA", "LA", "P"):
        image = image.convert("RGBA")
        background = Image.new("RGB", image.size, "white")
        background.paste(image, mask=image.getchannel("A"))
        return background
    return image.convert("RGB")
