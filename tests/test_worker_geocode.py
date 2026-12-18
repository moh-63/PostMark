from worker.geocode import lookup


def test_neighbourhood_is_grouped_under_its_city():
    place = lookup(38.7223, -9.1393)  # central Lisbon

    assert place.city == "Lisbon"
    assert place.country == "Portugal"
    assert place.country_code == "PT"


def test_small_town_far_from_a_big_city_keeps_its_own_name():
    place = lookup(46.5935, 7.9091)  # Lauterbrunnen; nearest 50k+ city is ~50 km away

    assert place.city == "Lauterbrunnen"


def test_middle_of_the_ocean_has_no_place():
    assert lookup(0.0, -30.0) is None
