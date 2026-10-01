import json

from api.handler import handler


def test_handler_returns_200_with_json_message():
    response = handler(event={}, context=None)

    assert response["statusCode"] == 200
    assert response["headers"]["Content-Type"] == "application/json"
    assert "Hello from" in json.loads(response["body"])["message"]
