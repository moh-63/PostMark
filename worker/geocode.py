"""Turn a GPS position into a place name, offline (no API key, no cost).

reverse_geocode returns the nearest place in the GeoNames list. Two problems
with using it as-is, both found by trying it:

1. Too precise for grouping. GeoNames lists a big city's districts as places
   of their own, with their own populations: central Lisbon comes back as
   "Intendente", and Barcelona as "Eixample" (266k people) or "Ciutat Vella"
   (102k). A trip would show one pin per district.
2. It always answers. A photo taken mid-Atlantic returns a town in Brazil
   1,000 km away. Fix: ignore results that are too far away.

Grouping rule (version 3, after Barcelona showed up as districts): a city's
reach grows with its size. At a typical dense-city density of about 3,000
people per km2, a city of population P covers a disc of radius
sqrt(P / (3000 * pi)), about 0.0103 * sqrt(P) km: 13 km for Barcelona,
15 km for Paris, 7 km for Lisbon, under 3 km for a town of 66,000.
Check the nearest city in each size class, biggest first; the photo belongs
to the first one whose radius it falls inside. Otherwise it keeps its own
place name. This replaced "nearest 50k+ place within 20 km", which picked
districts (Eixample) and swallowed nearby towns (Sintra, Positano).

Trade-off: towns grown into a big city (Badalona, L'Hospitalet) are grouped
under it, which is how travellers think of them. The precise `place` is
kept for display.
"""

import math
from dataclasses import dataclass

import reverse_geocode

SIZE_CLASSES = (5_000_000, 1_000_000, 500_000, 100_000, 50_000)  # biggest first
KM_PER_SQRT_PERSON = 0.0103  # radius of a disc at ~3,000 people per km2
NEAREST_MAX_KM = 50  # further than this from any known place: no place at all


@dataclass(frozen=True)
class Place:
    place: str  # most precise name, for display ("Eixample")
    city: str  # what the map groups pins by ("Barcelona")
    country: str
    country_code: str


def city_radius_km(population: int) -> float:
    return KM_PER_SQRT_PERSON * math.sqrt(population)


def lookup(lat: float, lon: float) -> Place | None:
    nearest = reverse_geocode.get((lat, lon))
    if _distance_km(lat, lon, nearest) > NEAREST_MAX_KM:
        return None

    city = nearest
    for min_population in SIZE_CLASSES:
        candidate = reverse_geocode.get((lat, lon), min_population=min_population)
        inside = _distance_km(lat, lon, candidate) <= city_radius_km(candidate["population"])
        # Never group across a border: pins are keyed by city and country.
        if inside and candidate["country_code"] == nearest["country_code"]:
            city = candidate
            break

    return Place(
        place=nearest["city"],
        city=city["city"],
        country=nearest["country"],
        country_code=nearest["country_code"],
    )


def _distance_km(lat: float, lon: float, result: dict) -> float:
    """Great-circle (haversine) distance between the photo and a result."""
    lat1, lon1 = math.radians(lat), math.radians(lon)
    lat2, lon2 = math.radians(result["latitude"]), math.radians(result["longitude"])
    a = (
        math.sin((lat2 - lat1) / 2) ** 2
        + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    )
    return 6371 * 2 * math.asin(math.sqrt(a))


def warm_up() -> None:
    """Load the city data now instead of on the first photo.

    The first lookups build search trees over ~150,000 places (one per size
    class), which took about 2 s in Lambda. Called at import time in the handler, so the cost
    lands in Lambda's init phase (once per container, and init gets a full
    CPU burst) instead of being added to the first photo's processing time.
    """
    reverse_geocode.get((0.0, 0.0))
    for min_population in SIZE_CLASSES:  # one search tree per size class
        reverse_geocode.get((0.0, 0.0), min_population=min_population)
