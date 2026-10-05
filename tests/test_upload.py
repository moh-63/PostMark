import pytest

from api.upload import validate_content_type



def test_accepts_jpeg():
    result = validate_content_type("image/jpeg")

    assert result == "image/jpeg"


def test_rejects_pdf():
    with pytest.raises(ValueError):
        validate_content_type("application/pdf")


def test_error_message_names_the_type():
    with pytest.raises(ValueError, match="application/pdf"):
        validate_content_type("application/pdf")
