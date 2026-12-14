"""Request and response shapes. Pydantic validates every request against
these before our code runs; invalid input becomes a 422 response."""

from datetime import date
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints, model_validator

TripName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
ContentType = Literal["image/jpeg", "image/png", "image/heic"]
MAX_FILES_PER_REQUEST = 50


class _Dates(BaseModel):
    start_date: date | None = None
    end_date: date | None = None

    @model_validator(mode="after")
    def end_after_start(self):
        if self.start_date and self.end_date and self.end_date < self.start_date:
            raise ValueError("the trip ends before it starts")
        return self


class TripCreate(_Dates):
    name: TripName


class TripUpdate(_Dates):
    name: TripName | None = None


class Stats(BaseModel):
    photos: int = 0
    cities: int = 0
    countries: int = 0
    first_date: str | None = None
    last_date: str | None = None


class Photo(BaseModel):
    photo_id: str
    trip_id: str
    status: str
    taken_at: str | None = None
    taken_date: str | None = None
    utc_offset: str | None = None
    place: str | None = None
    city: str | None = None
    country: str | None = None
    country_code: str | None = None
    lat: float | None = None
    lon: float | None = None
    width: int | None = None
    height: int | None = None
    thumb_url: str | None = None  # 400 px, signed, expires
    image_url: str | None = None  # 1600 px, signed, expires
    note: str | None = None
    reject_reason: str | None = None


class Pin(BaseModel):
    """One map pin per city, as decided in STACK.md (no clustering library)."""

    city: str
    country: str | None
    country_code: str | None
    lat: float
    lon: float
    count: int
    photo_ids: list[str]
    trip_ids: list[str]  # lets the My trips map zoom to one trip's pins
    thumb_url: str | None = None


class Day(BaseModel):
    date: str | None  # None = photos with no capture date
    photo_ids: list[str]


class Trip(BaseModel):
    trip_id: str
    name: str
    start_date: str | None = None
    end_date: str | None = None
    created_at: str
    stats: Stats = Stats()
    cover_url: str | None = None


class TripList(BaseModel):
    trips: list[Trip]
    pins: list[Pin]  # every photo of every trip, for the My trips map
    stats: Stats


class TripDetail(BaseModel):
    trip: Trip
    photos: list[Photo]
    pins: list[Pin]
    days: list[Day]


class UploadFile(BaseModel):
    content_type: ContentType


class UploadRequest(BaseModel):
    files: list[UploadFile] = Field(min_length=1, max_length=MAX_FILES_PER_REQUEST)


class PresignedUpload(BaseModel):
    photo_id: str
    url: str
    fields: dict[str, str]


class UploadResponse(BaseModel):
    uploads: list[PresignedUpload]
