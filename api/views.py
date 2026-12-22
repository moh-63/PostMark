"""Turn raw DynamoDB items into what the pages show: trips with stats, map
pins grouped by city, and the day-by-day timeline. Pure functions with no AWS
calls, so they are easy to test."""

from collections import Counter, defaultdict
from collections.abc import Callable

from api.models import Day, Photo, Pin, Stats, Trip

URL_EXPIRES_SECONDS = 3600


def split_items(items: list[dict]) -> tuple[list[dict], list[dict]]:
    trips = [i for i in items if i["sk"].startswith("TRIP#")]
    photos = [i for i in items if i["sk"].startswith("PHOTO#")]
    return trips, photos


def photo_view(item: dict, sign: Callable[[str], str]) -> Photo:
    fields = {k: v for k, v in item.items() if k in Photo.model_fields}
    for number in ("lat", "lon"):
        if number in fields:
            fields[number] = float(fields[number])  # DynamoDB returns Decimal
    if item.get("status") == "processed":
        fields["thumb_url"] = sign(item["thumb_sm_key"])
        fields["image_url"] = sign(item["thumb_md_key"])
    return Photo(**fields)


def sort_photos(photos: list[Photo]) -> list[Photo]:
    # Oldest first, undated photos last: the order of a journal.
    return sorted(photos, key=lambda p: (p.taken_at is None, p.taken_at or "", p.photo_id))


def stats(photos: list[Photo]) -> Stats:
    done = [p for p in photos if p.status == "processed"]
    dates = sorted(p.taken_date for p in done if p.taken_date)
    return Stats(
        photos=len(done),
        cities=len({(p.city, p.country_code) for p in done if p.city}),
        countries=len({p.country_code for p in done if p.country_code}),
        first_date=dates[0] if dates else None,
        last_date=dates[-1] if dates else None,
    )


def pins(photos: list[Photo]) -> list[Pin]:
    """One pin per city, placed at the average position of its photos."""
    groups = defaultdict(list)
    for photo in sort_photos(photos):
        if photo.status == "processed" and photo.city and photo.lat is not None:
            groups[(photo.city, photo.country_code)].append(photo)
    result = [
        Pin(
            city=city,
            country=group[0].country,
            country_code=code,
            lat=round(sum(p.lat for p in group) / len(group), 5),
            lon=round(sum(p.lon for p in group) / len(group), 5),
            count=len(group),
            photo_ids=[p.photo_id for p in group],
            trip_ids=sorted({p.trip_id for p in group}),
            places=_places(group),
            thumb_url=group[0].thumb_url,
        )
        for (city, code), group in groups.items()
    ]
    return sorted(result, key=lambda pin: -pin.count)


def _places(group: list[Photo]) -> list[str]:
    """The precise places behind a city pin ("Eixample", "Gracia"), most photos
    first. The city's own name is left out: the pin already shows it."""
    counts = Counter(p.place for p in group if p.place and p.place != p.city)
    return [place for place, _ in counts.most_common()]


def days(photos: list[Photo]) -> list[Day]:
    by_day = defaultdict(list)
    for photo in sort_photos(photos):
        if photo.status == "processed":
            by_day[photo.taken_date].append(photo.photo_id)
    return [Day(date=d, photo_ids=ids) for d, ids in by_day.items()]


def trip_view(item: dict, photos: list[Photo]) -> Trip:
    ordered = [p for p in sort_photos(photos) if p.status == "processed"]
    trip_stats = stats(photos)
    return Trip(
        trip_id=item["trip_id"],
        name=item["name"],
        # The trip runs from its earliest photo to its latest. Dates typed in
        # by earlier versions (still on old items) are ignored.
        start_date=trip_stats.first_date,
        end_date=trip_stats.last_date,
        created_at=item["created_at"],
        stats=trip_stats,
        cover_url=ordered[0].thumb_url if ordered else None,
    )
