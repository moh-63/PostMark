import pytest

from worker.keys import InvalidKey, parse_upload_key


def test_parses_user_trip_and_photo():
    key = parse_upload_key("uploads/u-1/t-1/p-1.heic")

    assert (key.user_id, key.trip_id, key.photo_id, key.ext) == ("u-1", "t-1", "p-1", "heic")
    assert key.thumb("sm") == "thumbs/u-1/t-1/p-1/sm.jpg"


@pytest.mark.parametrize(
    "key",
    [
        "thumbs/u-1/t-1/p-1/sm.jpg",  # our own output must not trigger processing
        "uploads/p-1.jpg",  # old flat layout
        "uploads/../t-1/p-1.jpg",  # path tricks
        "uploads/u-1/t-1/p-1.gif",  # type we do not accept
        "uploads/u 1/t-1/p-1.jpg",
    ],
)
def test_rejects_anything_else(key):
    with pytest.raises(InvalidKey):
        parse_upload_key(key)
