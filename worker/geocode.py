"""Turn a GPS position into a place name, offline (no API key, no cost).

reverse_geocode returns the nearest place in the GeoNames list. Two problems
with using it as-is, both found by trying it:

1. Too precise for grouping. GeoNames lists a big city's districts as places
   of their own, with their own populations: central Lisbon comes back as
   "Intendente", and Barcelona as "Eixample" (266k people) or "Ciutat Vella"
   (102k). A trip would show one pin per district.
2. It always answers. A photo taken mid-Atlantic returns a town in Brazil
   1,000 km away. Fix: ignore results that are too far away.

Grouping rule (version 4). A photo is grouped under a city when both hold:

- It is within the city's reach, which grows with its size. At a typical
  dense-city density of about 3,000 people per km2, a city of population P
  covers a disc of radius sqrt(P / (3000 * pi)), about 0.0103 * sqrt(P) km:
  13 km for Barcelona, 7 km for Lisbon, under 3 km for a town of 66,000.
- It is in the city's own municipality, read from the nearest GeoNames point:
  Eixample and Barcelona share municipality code 08019, but Badalona is 08015,
  a city of its own, so it gets its own pin.

If several cities qualify, the one in the biggest size class wins, then the
nearest. If none does, the photo keeps its own place name.

Version 3 used reach alone, which put Badalona and L'Hospitalet under
Barcelona. The precise `place` ("Eixample") is always kept for display.

The codes come from data/municipalities.json.gz (GeoNames, CC BY 4.0), built
by scripts/build_municipalities.py.
"""

import gzip
import json
import math
from dataclasses import dataclass
from functools import cache
from pathlib import Path

import reverse_geocode
from scipy.spatial import cKDTree

DATA_FILE = Path(__file__).parent / "data" / "municipalities.json.gz"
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
    if distance_km(lat, lon, nearest["latitude"], nearest["longitude"]) > NEAREST_MAX_KM:
        return None
    return Place(
        place=nearest["city"],
        city=_group(lat, lon, nearest),
        country=nearest["country"],
        country_code=nearest["country_code"],
    )


def _group(lat: float, lon: float, nearest: dict) -> str:
    """The name of the city this photo belongs to, or its nearest place's own name."""
    in_reach = []
    # Never group across a border: only cities of the photo's own country.
    for name, city_lat, city_lon, population, codes in _cities().get(nearest["country_code"], []):
        if abs(lat - city_lat) > 1:  # over 110 km away: skip the slower exact distance
            continue
        km = distance_km(lat, lon, city_lat, city_lon)
        if km <= city_radius_km(population):
            size_class = next(i for i, size in enumerate(SIZE_CLASSES) if population >= size)
            in_reach.append((size_class, km, name, codes))
    if not in_reach:
        return nearest["city"]
    in_reach.sort()

    is_district, codes = _municipality(lat, lon)
    for _, _, name, city_codes in in_reach:
        if same_municipality(codes, city_codes):
            return name
    # A district is part of some city even when the codes disagree: St Kilda is
    # a district of Melbourne in another council area. Distance decides.
    return in_reach[0][2] if is_district else nearest["city"]


def _municipality(lat: float, lon: float) -> tuple[bool, str]:
    """(is a district, administrative codes) of the nearest GeoNames point."""
    tree, points = _points()
    _, index = tree.query(_on_sphere(lat, lon))
    _, _, is_district, codes = points[index]
    return bool(is_district), codes


def same_municipality(a: str, b: str) -> bool:
    """Compare codes like "ES.56.B.08019.02" (country, region, ..., district).

    An empty part means "not recorded" or "covers all of it" (London has no
    borough code), so only two known, different parts make them separate.
    """
    return all(not x or not y or x == y for x, y in zip(a.split("."), b.split("."), strict=False))


def distance_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle (haversine) distance between two positions."""
    lat1, lon1, lat2, lon2 = map(math.radians, (lat1, lon1, lat2, lon2))
    a = (
        math.sin((lat2 - lat1) / 2) ** 2
        + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    )
    return 6371 * 2 * math.asin(math.sqrt(a))


def _on_sphere(lat: float, lon: float) -> tuple[float, float, float]:
    # As a 3D position, so "nearest" is right everywhere: a degree of longitude
    # is 111 km at the equator but half that in Oslo.
    lat, lon = math.radians(lat), math.radians(lon)
    return math.cos(lat) * math.cos(lon), math.cos(lat) * math.sin(lon), math.sin(lat)


@cache
def _data() -> dict:
    with gzip.open(DATA_FILE) as file:
        return json.load(file)


def _cities() -> dict[str, list]:
    return _data()["cities"]


@cache
def _points() -> tuple[cKDTree, list]:
    points = _data()["points"]
    return cKDTree([_on_sphere(p[0], p[1]) for p in points]), points


def warm_up() -> None:
    """Load the place data now instead of on the first photo.

    Called at import time in the handler, so the cost lands in Lambda's init
    phase (once per container, and init gets a full CPU burst) instead of
    being added to the first photo's processing time.
    """
    lookup(0.0, 0.0)
    _points()
