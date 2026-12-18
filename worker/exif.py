"""Read the capture time and GPS position from a photo's EXIF data.

Phones store both in EXIF: the time in the Exif sub-directory, the position in
the GPS sub-directory as degrees/minutes/seconds plus N/S and E/W letters.
Anything missing or malformed becomes None instead of an error: a photo with
no GPS is still a valid photo (the UI asks the user to place it on the map).
"""

import math
from dataclasses import dataclass
from datetime import datetime

# EXIF tag numbers (from the EXIF 2.3 standard).
EXIF_IFD = 0x8769
GPS_IFD = 0x8825
DATETIME = 0x0132  # IFD0: last modified, used only as a fallback
DATETIME_ORIGINAL = 0x9003  # Exif IFD: when the photo was taken
OFFSET_TIME_ORIGINAL = 0x9011  # Exif IFD: e.g. "+01:00"
GPS_LAT_REF, GPS_LAT, GPS_LON_REF, GPS_LON = 1, 2, 3, 4


@dataclass(frozen=True)
class PhotoMetadata:
    taken_at: str | None = None  # local time where the photo was taken, ISO 8601
    utc_offset: str | None = None  # "+01:00" when the phone recorded it
    lat: float | None = None
    lon: float | None = None

    @property
    def taken_date(self) -> str | None:
        """The local calendar day, which is what the day-by-day timeline groups by."""
        return self.taken_at[:10] if self.taken_at else None

    @property
    def has_location(self) -> bool:
        return self.lat is not None and self.lon is not None


def read_metadata(image) -> PhotoMetadata:
    exif = image.getexif()
    exif_ifd = exif.get_ifd(EXIF_IFD)
    lat, lon = _read_gps(exif.get_ifd(GPS_IFD))
    return PhotoMetadata(
        taken_at=_parse_datetime(exif_ifd.get(DATETIME_ORIGINAL) or exif.get(DATETIME)),
        utc_offset=_parse_offset(exif_ifd.get(OFFSET_TIME_ORIGINAL)),
        lat=lat,
        lon=lon,
    )


def _parse_datetime(value) -> str | None:
    # EXIF writes "2026:07:14 18:30:00" (colons in the date). Store it as
    # local time: a traveller wants "the evening in Lisbon", not UTC.
    if not isinstance(value, str):
        return None
    try:
        return datetime.strptime(value.strip("\x00 "), "%Y:%m:%d %H:%M:%S").isoformat()
    except ValueError:
        return None


def _parse_offset(value) -> str | None:
    if isinstance(value, str) and len(value) == 6 and value[0] in "+-" and value[3] == ":":
        return value
    return None


def _read_gps(gps: dict) -> tuple[float | None, float | None]:
    lat = _to_degrees(gps.get(GPS_LAT), gps.get(GPS_LAT_REF), "S", 90)
    lon = _to_degrees(gps.get(GPS_LON), gps.get(GPS_LON_REF), "W", 180)
    if lat is None or lon is None:
        return None, None
    # Exactly 0,0 ("Null Island") is what broken cameras write when they had no fix.
    if lat == 0 and lon == 0:
        return None, None
    return lat, lon


def _to_degrees(dms, ref, negative_ref: str, limit: float) -> float | None:
    try:
        degrees, minutes, seconds = (float(part) for part in dms)
    except TypeError, ValueError, ZeroDivisionError:
        return None
    value = degrees + minutes / 60 + seconds / 3600
    if not math.isfinite(value) or value > limit:
        return None
    if isinstance(ref, bytes):
        ref = ref.decode(errors="ignore")
    if isinstance(ref, str) and ref.strip("\x00 ").upper() == negative_ref:
        value = -value
    return round(value, 6)  # ~10 cm: more digits are noise
