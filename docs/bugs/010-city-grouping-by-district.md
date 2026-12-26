# Bug 010: Barcelona showed up as four "cities" (grouping by district)

| | |
|---|---|
| Date | 21 Dec 2026 |
| Found during | Using the app on a phone: a Barcelona trip listed Ciutat Vella, Eixample and Gràcia as separate places |
| Severity | Medium: wrong pins and stats (one trip, one city, counted as several), and the same rule also misplaced towns elsewhere |
| Status | Fixed (PROCESSOR_VERSION 3), existing photos regrouped. Refined on 22 Dec (PROCESSOR_VERSION 4), see the update below |

## What happened

A trip to Barcelona and Granada showed four places on the globe and in the
place list:

```
Granada 8 · Ciutat Vella 2 · Gràcia 1 · Eixample 1
```

Ciutat Vella, Eixample and Gràcia are districts of Barcelona. A traveller
expects one pin: Barcelona.

## Background: how the worker names a place

The worker looks up each photo's GPS position offline with `reverse_geocode`
(GeoNames data). That returns the **nearest** named place, which is often far
more precise than a traveller thinks: central Lisbon comes back as
"Intendente". So the worker keeps two names:

- `place`: the nearest name, for the photo's details ("Eixample").
- `city`: what the map groups pins by. Rule since PR 2: the nearest place with
  **50,000+ people**, if it is within **20 km**; otherwise the nearest place.

## Root cause

The rule was designed and tested on Lisbon, whose districts are small in
GeoNames. Barcelona's are not: GeoNames lists them as places with **their own
populations**, above the 50,000 threshold.

| Nearest 50k+ place to a photo in… | Population in GeoNames |
|---|---|
| Eixample | 266,477 |
| Ciutat Vella | 102,347 |
| Gràcia ("la Vila de Gràcia") | 50,928 |
| Sagrada Família | 51,623 |
| *Barcelona itself* | *1,620,343* |

The nearest 50k+ place was always the district, so each district became a
"city". Checking the rule against more places showed it was wrong in the other
direction too. It swallowed small towns into bigger neighbours within 20 km:

- Sintra became "Algueirão" (a suburb of 66,000)
- Positano became "Castellammare di Stabia" (8 km away in the data)

Times Square became "East Village", and Brooklyn "East Flatbush".

### Why it was not caught earlier

The tests covered Lisbon (one city), Lauterbrunnen (a far-away town) and the
mid-ocean case. A fixed population threshold behaves very differently in
cities whose districts are big, and no test used such a city.

## Fix: a city's reach grows with its size

At a typical dense-city density of about 3,000 people per km², a city of
population P covers a disc of radius √(P / (3000·π)) ≈ **0.0103·√P km**:

| City | Population | Reach |
|---|---|---|
| Tokyo | 9.7 M | 32 km |
| Barcelona | 1.6 M | 13 km |
| Lisbon | 0.5 M | 7 km |
| Granada | 0.23 M | 5 km |
| A town of 66,000 | 66 k | under 3 km |

The worker checks the nearest city in each size class, biggest first (5 M, 1 M,
500 k, 100 k, 50 k). The photo belongs to the first one whose reach it falls
inside, and only within the same country, because pins are keyed by city and
country. If none qualifies, the photo keeps its own place name.

## Results

| Place | Before | After |
|---|---|---|
| Ciutat Vella, Eixample, Gràcia, Sagrada Família, Barceloneta | 5 different cities | **Barcelona** |
| Sintra | Algueirão | **Sintra** |
| Positano | Castellammare di Stabia | **Positano** |
| Times Square, Brooklyn | East Village, East Flatbush | **New York City** |
| Shibuya | Tokyo | Tokyo |
| Lisbon centre, Belém | Lisbon, Amadora | **Lisbon**, **Lisbon** |
| Versailles, Granada, Kyoto, Lauterbrunnen | unchanged | unchanged |

Trade-off: towns that have grown into a big city (Badalona and L'Hospitalet
next to Barcelona, Gaia next to Porto) are now grouped under it. That is how
travellers think of them, and the precise name is still shown per photo.

## Tests

`tests/test_worker_geocode.py` now has 17 cases: Barcelona's districts, towns
next to bigger places, districts of New York, Tokyo and Granada, the reach
formula, and the mid-ocean case. Run against the old rule, **9 of them fail**;
with the new rule all pass.

## Existing photos

`PROCESSOR_VERSION` went from 2 to 3, and `scripts/reprocess_photos.py` copies
each original onto itself in S3, which sends a fresh "object created" event
without downloading or changing the file. The worker reprocesses the photo,
and the higher version lets the new result replace the old one. Only the
worker's own attributes change.

All 12 existing photos were regrouped within seconds:

```
before: Granada 8 · Ciutat Vella 2 · Gràcia 1 · Eixample 1
after:  Granada 8 · Barcelona 4
```

## Cost

The worker now builds six search trees at startup instead of two. Measured in
Lambda: cold starts take about 4.0 s instead of 2.6 s. Processing a photo is
unchanged (about 0.2–0.5 s), because the trees are built once per container,
during Lambda's init phase.

## Update, 22 Dec 2026: neighbouring cities get their own pin

The trade-off above turned out to be wrong for real use: Badalona and
L'Hospitalet are cities of their own, not parts of Barcelona. Distance alone
cannot tell them apart from Eixample, which is just as close.

GeoNames can. Each place has administrative codes, and in Spain they name the
municipality:

| Place | Municipality code | Result |
|---|---|---|
| Barcelona | 08019 | |
| Eixample | 08019 | grouped under Barcelona |
| Badalona | 08015 | its own pin |
| L'Hospitalet | 08101 | its own pin |

So a photo now joins a city only if it is within the city's reach **and** in
the same municipality. Details that mattered:

- **Missing codes are not evidence.** London has no borough code, Westminster
  does. Only two known, different codes separate places.
- **Districts always belong somewhere.** St Kilda is a district of Melbourne in
  another council area, so for places GeoNames marks as a district, distance
  decides when the codes disagree.
- **The library drops these fields**, so `scripts/build_municipalities.py` saves
  them in a 0.9 MB file (`worker/data/municipalities.json.gz`).
- **Replacing the library's place list was rejected:** the newest GeoNames
  download no longer contains Sintra, so names that are right today would break.

The rule was compared with the old one on about 150 places worldwide before it
was adopted. It is general, so Vila Nova de Gaia (Porto), Hoboken (New York) and
Yokohama (Tokyo) also get their own pins. Known limit: right at a border the
nearest known point can be in the next town, so Barcelona's airport is El Prat,
which is officially correct.

The city pin now also lists its neighbourhoods in smaller text ("Barcelona:
Barri Gòtic, Gràcia +1").

One search now replaces six, so cold starts in Lambda went from about 4.0 s to
**2.3 s**, faster than before this bug was first fixed (2.6 s).

## What I learned

- A rule tuned on one city is tuned to that city. Test grouping rules on
  places with different shapes: big districts, small towns beside big ones,
  megacities.
- Fixed thresholds ("50,000 people", "20 km") rarely survive real data. A
  scale that grows with the thing being measured (reach ∝ √population) fits
  far more cases with fewer special cases.
- Keep a way to reprocess. Because the worker is idempotent and versioned, a
  better rule could be applied to existing data in seconds, safely.
- A trade-off written down as "how travellers think of them" was a guess. The
  first real user disagreed the next day.
