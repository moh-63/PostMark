import pytest

from worker.geocode import city_radius_km, lookup


def test_neighbourhood_is_grouped_under_its_city():
    place = lookup(38.7223, -9.1393)  # central Lisbon, nearest entry "Intendente"

    assert place.city == "Lisbon"
    assert place.place == "Intendente"  # the precise name is kept for display
    assert place.country == "Portugal"
    assert place.country_code == "PT"


@pytest.mark.parametrize(
    ("spot", "lat", "lon"),
    [
        # GeoNames lists Barcelona's districts with their own populations
        # (Eixample 266k), so the old 50k rule showed one pin per district.
        ("Ciutat Vella", 41.3809, 2.1778),
        ("Eixample", 41.3917, 2.1649),
        ("Gracia", 41.4036, 2.1567),
        ("Sagrada Familia", 41.4036, 2.1744),
        ("Barceloneta", 41.3784, 2.1925),
    ],
)
def test_barcelona_districts_are_one_city(spot, lat, lon):
    assert lookup(lat, lon).city == "Barcelona", spot


@pytest.mark.parametrize(
    ("lat", "lon", "city"),
    [
        (38.8029, -9.3817, "Sintra"),  # was grouped under Algueirao
        (40.6281, 14.4850, "Positano"),  # was grouped under Castellammare di Stabia
        (48.8049, 2.1204, "Versailles"),  # 17 km from Paris: outside its reach
        (46.5935, 7.9091, "Lauterbrunnen"),
    ],
)
def test_towns_near_bigger_places_keep_their_own_name(lat, lon, city):
    assert lookup(lat, lon).city == city


def test_middle_of_the_ocean_has_no_place():
    assert lookup(0.0, -30.0) is None


@pytest.mark.parametrize(
    ("lat", "lon", "city"),
    [
        (40.7580, -73.9855, "New York City"),  # Times Square
        (40.6782, -73.9442, "New York City"),  # Brooklyn
        (35.6595, 139.7005, "Tokyo"),  # Shibuya
        (37.1761, -3.5881, "Granada"),  # Alhambra
        (34.9671, 135.7727, "Kyoto"),  # Fushimi Inari
    ],
)
def test_big_cities_gather_their_districts(lat, lon, city):
    assert lookup(lat, lon).city == city


def test_reach_grows_with_city_size():
    assert city_radius_km(1_620_343) == pytest.approx(13.1, abs=0.1)  # Barcelona
    assert city_radius_km(66_250) < 3  # a town of 66k reaches under 3 km
