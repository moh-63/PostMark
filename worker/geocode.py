"""Turn a GPS position into a place name, offline (no API key, no cost).

reverse_geocode returns the nearest place in the GeoNames list. Two problems
with using it as-is, both found by trying it:

1. Too precise for grouping. Central Lisbon comes back as "Intendente" (a
   neighbourhood), so a trip would show many pins for one city. Fix: also look
   up the nearest *big* place (50k+ people); if it is close, group under it.
2. It always answers. A photo taken mid-Atlantic returns a town in Brazil
   1,000 km away. Fix: ignore results that are too far away.

Known trade-off: the 20 km rule can also group a famous small town under a
bigger neighbour (Sintra -> Algueirao). The precise `place` is kept for
display, and a user-editable city is a possible later improvement.
"""

import math
from dataclasses import dataclass

import reverse_geocode

BIG_CITY_POPULATION = 50_000
BIG_CITY_MAX_KM = 20  # group under a big city only if it is this close
NEAREST_MAX_KM = 50  # further than this from any known place: no place at all


@dataclass(frozen=True)
class Place:
    place: str  # most precise name, for display ("Intendente")
    city: str  # what the map groups pins by ("Lisbon")
    country: str
    country_code: str


def lookup(lat: float, lon: float) -> Place | None:
    nearest = reverse_geocode.get((lat, lon))
    if _distance_km(lat, lon, nearest) > NEAREST_MAX_KM:
        return None

    big = reverse_geocode.get((lat, lon), min_population=BIG_CITY_POPULATION)
    close_big = big if _distance_km(lat, lon, big) <= BIG_CITY_MAX_KM else nearest

    return Place(
        place=nearest["city"],
        city=close_big["city"],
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

    The first lookup builds two search trees over ~150,000 places, which took
    about 2 s in Lambda. Called at import time in the handler, so the cost
    lands in Lambda's init phase (once per container, and init gets a full
    CPU burst) instead of being added to the first photo's processing time.
    """
    reverse_geocode.get((0.0, 0.0))
    reverse_geocode.get((0.0, 0.0), min_population=BIG_CITY_POPULATION)
