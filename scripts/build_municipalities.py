"""Build worker/data/municipalities.json.gz: which municipality a position is in.

Why: reverse_geocode finds the nearest place, but drops two GeoNames fields the
worker needs to tell a district (Eixample, part of Barcelona) from a separate
city next door (Badalona): the feature code and the administrative codes. This
script saves what worker/geocode.py needs:

    cities  every place of 50,000+ people that is not a district, by country,
            with the library's own names and populations, plus its codes
    points  every place near such a city, with its codes: the nearest one tells
            which municipality a photo is in

Usage (from the repo root), only needed again if reverse_geocode is updated:
    curl -o cities1000.zip https://download.geonames.org/export/dump/cities1000.zip
    python scripts/build_municipalities.py cities1000.zip

Data: GeoNames (https://www.geonames.org), licensed CC BY 4.0, reduced here.
"""

import gzip
import json
import sys
import zipfile
from collections import defaultdict
from pathlib import Path

import reverse_geocode

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from worker.geocode import DATA_FILE, city_radius_km, distance_km  # noqa: E402

LIBRARY_DATA = Path(reverse_geocode.__file__).parent / "geocode.gz"
MIN_CITY_POPULATION = 50_000
# GeoNames feature codes for a part of a town (PPLX: "section of populated
# place") or a place that is not a town of its own (locality).
DISTRICT_CODES = {"PPLX", "PPLL"}
GONE_CODES = {"PPLQ", "PPLH", "PPLW", "PPLCH"}  # abandoned, historical, destroyed
SAME_PLACE_KM = 5
MARGIN_KM = 10  # a photo can be nearer to a city than its nearest place is


def read_geonames(zip_path: str) -> dict:
    """country -> [{name, lat, lon, population, district, codes}]"""
    places = defaultdict(list)
    with zipfile.ZipFile(zip_path) as archive:
        text = archive.read("cities1000.txt").decode("utf-8")
    for line in text.splitlines():
        row = line.split("\t")
        if row[7] in GONE_CODES:
            continue
        place = {
            "name": row[1],
            "lat": float(row[4]),
            "lon": float(row[5]),
            "population": int(row[14]),
            "district": row[7] in DISTRICT_CODES,
            # Country first, so places in two countries never match.
            "codes": ".".join([row[8], *row[10:14]]).rstrip("."),
        }
        places[row[8]].append(place)
    return places


def find_same_place(city: dict, candidates: list[dict]) -> dict | None:
    """The GeoNames entry for a library city: the closest one with its name or,
    if it was renamed since (Caloocan City -> Caloocan), the biggest one there."""
    near = []
    for c in candidates:
        if abs(c["lat"] - city["latitude"]) < 0.1:
            km = distance_km(city["latitude"], city["longitude"], c["lat"], c["lon"])
            if km <= SAME_PLACE_KM:
                near.append((km, c))
    same_name = [(km, c) for km, c in near if c["name"] == city["city"]]
    if same_name:
        return min(same_name, key=lambda pair: pair[0])[1]
    return max((c for _, c in near), key=lambda c: c["population"], default=None)


def main(zip_path: str) -> None:
    geonames = read_geonames(zip_path)
    with gzip.open(LIBRARY_DATA) as file:
        library = json.load(file)

    cities = defaultdict(list)
    unknown = []
    for place in library:
        if place["population"] < MIN_CITY_POPULATION:
            continue
        country = place["country_code"]
        found = find_same_place(place, geonames[country])
        if found is None:  # known by country only: grouped by distance alone
            unknown.append(place["city"])
        elif found["district"] and found["name"] == place["city"]:
            continue
        cities[country].append(
            [
                place["city"],
                place["latitude"],
                place["longitude"],
                place["population"],
                found["codes"] if found else country,
            ]
        )

    points = [
        [p["lat"], p["lon"], int(p["district"]), p["codes"]]
        for country, places in geonames.items()
        for p in places
        if any(
            abs(p["lat"] - lat) < 1
            and distance_km(p["lat"], p["lon"], lat, lon) <= city_radius_km(population) + MARGIN_KM
            for _, lat, lon, population, _ in cities[country]
        )
    ]

    raw = json.dumps(
        {"cities": cities, "points": points}, ensure_ascii=False, separators=(",", ":")
    )
    DATA_FILE.parent.mkdir(exist_ok=True)
    DATA_FILE.write_bytes(gzip.compress(raw.encode(), mtime=0))  # mtime=0: same input, same file
    print(f"{sum(map(len, cities.values()))} cities ({len(unknown)} without codes: {unknown[:10]})")
    print(f"{len(points)} points, {DATA_FILE.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main(sys.argv[1])
