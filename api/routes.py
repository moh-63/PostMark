"""HTTP routes. Every route below requires a signed-in user (UserId), and
every lookup is keyed by that user's id, so asking for someone else's trip
or photo returns 404 exactly like a trip that does not exist: the API never
reveals whether another user's id is real."""

import uuid
from typing import Annotated

from fastapi import APIRouter, HTTPException, Path, Response, status

from api import aws, db, storage, views
from api.auth import UserId
from api.config import settings
from api.models import (
    Photo,
    TripCreate,
    TripDetail,
    TripList,
    TripUpdate,
    UploadRequest,
    UploadResponse,
)
from api.models import Trip as TripOut
from api.upload import create_presigned_upload

router = APIRouter()

# Ids are UUIDs we generated; anything else is rejected with a 422 before any
# database call (and can never smuggle "#" into a DynamoDB key).
TripId = Annotated[uuid.UUID, Path()]
PhotoId = Annotated[uuid.UUID, Path()]


def _trip_or_404(user_id: str, trip_id: uuid.UUID) -> dict:
    trip = db.get_trip(aws.table(), user_id, str(trip_id))
    if not trip:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "trip not found")
    return trip


def _photos(items: list[dict]) -> list[Photo]:
    return [views.photo_view(item, storage.sign) for item in items]


# --- Trips --------------------------------------------------------------------


@router.get("/trips", response_model=TripList)
def list_trips(user_id: UserId):
    # One Query returns all of this user's trips AND photos (same partition),
    # so the My trips page needs a single DynamoDB call.
    trips, photo_items = views.split_items(db.query_all(aws.table(), user_id))
    photos = _photos(photo_items)
    by_trip: dict[str, list[Photo]] = {}
    for photo in photos:
        by_trip.setdefault(photo.trip_id, []).append(photo)
    trip_views = [views.trip_view(t, by_trip.get(t["trip_id"], [])) for t in trips]
    trip_views.sort(key=lambda t: t.start_date or t.created_at[:10], reverse=True)
    return TripList(trips=trip_views, pins=views.pins(photos), stats=views.stats(photos))


@router.post("/trips", response_model=TripOut, status_code=status.HTTP_201_CREATED)
def create_trip(body: TripCreate, user_id: UserId):
    trip_id = str(uuid.uuid4())
    item = db.create_trip(aws.table(), user_id, trip_id, body.name, body.start_date, body.end_date)
    return views.trip_view(item, [])


@router.get("/trips/{trip_id}", response_model=TripDetail)
def get_trip(trip_id: TripId, user_id: UserId):
    trip = _trip_or_404(user_id, trip_id)
    photos = views.sort_photos(_photos(db.query_all(aws.table(), user_id, f"PHOTO#{trip_id}#")))
    return TripDetail(
        trip=views.trip_view(trip, photos),
        photos=photos,
        pins=views.pins(photos),
        days=views.days(photos),
    )


@router.patch("/trips/{trip_id}", response_model=TripOut)
def update_trip(trip_id: TripId, body: TripUpdate, user_id: UserId):
    changes = body.model_dump(exclude_unset=True)
    if "name" in changes and changes["name"] is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "name cannot be removed")
    try:
        item = db.update_trip(aws.table(), user_id, str(trip_id), changes)
    except db.DateOrderError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from None
    if not item:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "trip not found")
    photos = _photos(db.query_all(aws.table(), user_id, f"PHOTO#{trip_id}#"))
    return views.trip_view(item, photos)


@router.delete("/trips/{trip_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_trip(trip_id: TripId, user_id: UserId):
    trip = _trip_or_404(user_id, trip_id)
    table = aws.table()
    # Order matters. The trip item goes first: the worker only saves a photo
    # if its trip still exists, so from this moment no photo of this trip can
    # be (re)created, even one that is being processed right now.
    db.delete_items(table, [trip])
    db.delete_items(table, db.query_all(table, user_id, f"PHOTO#{trip_id}#"))
    storage.delete_prefixes(
        f"uploads/{user_id}/{trip_id}/",
        f"thumbs/{user_id}/{trip_id}/",
        f"rejected/{user_id}/{trip_id}/",
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --- Uploads and photos -------------------------------------------------------


@router.post(
    "/trips/{trip_id}/uploads", response_model=UploadResponse, status_code=status.HTTP_201_CREATED
)
def create_uploads(trip_id: TripId, body: UploadRequest, user_id: UserId):
    """Presigned S3 uploads for up to 50 files. The browser then uploads each
    file and polls GET /trips/{trip_id}/photos/{photo_id}: 404 means still
    processing, then the photo appears with status processed or rejected."""
    _trip_or_404(user_id, trip_id)
    if not db.take_upload_quota(aws.table(), user_id, len(body.files)):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "daily upload limit reached")
    uploads = [
        create_presigned_upload(
            aws.s3(), settings().photos_bucket, f.content_type, user_id, str(trip_id)
        )
        for f in body.files
    ]
    return UploadResponse(uploads=uploads)


@router.get("/trips/{trip_id}/photos/{photo_id}", response_model=Photo)
def get_photo(trip_id: TripId, photo_id: PhotoId, user_id: UserId):
    item = db.get_photo(aws.table(), user_id, str(trip_id), str(photo_id))
    if not item:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "photo not found (or still processing)")
    return views.photo_view(item, storage.sign)


@router.delete("/trips/{trip_id}/photos/{photo_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_photo(trip_id: TripId, photo_id: PhotoId, user_id: UserId):
    item = db.get_photo(aws.table(), user_id, str(trip_id), str(photo_id))
    if not item:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "photo not found")
    # Files first, then the record: if this fails halfway, the photo is still
    # listed and the user can retry, instead of files with no record pointing
    # at them. The note lives on the same item, so it goes with it.
    storage.delete_prefixes(
        f"uploads/{user_id}/{trip_id}/{photo_id}.",
        f"thumbs/{user_id}/{trip_id}/{photo_id}/",
        f"rejected/{user_id}/{trip_id}/{photo_id}.",
    )
    db.delete_items(aws.table(), [item])
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --- Account ------------------------------------------------------------------


@router.delete("/account", status_code=status.HTTP_204_NO_CONTENT)
def delete_account(user_id: UserId):
    """Delete everything: files, records, then the sign-in itself."""
    table = aws.table()
    trips, others = views.split_items(db.query_all(table, user_id))
    db.delete_items(table, trips)  # trips first, for the same reason as delete_trip
    storage.delete_prefixes(f"uploads/{user_id}/", f"thumbs/{user_id}/", f"rejected/{user_id}/")
    db.delete_items(table, db.query_all(table, user_id))
    # Last, so a failure above leaves a user who can sign in and retry.
    aws.cognito().admin_delete_user(UserPoolId=settings().user_pool_id, Username=user_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
