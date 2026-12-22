"""API tests: FastAPI TestClient against fake AWS (moto).

Sign-in is simulated the same way API Gateway delivers it: Mangum puts the
Lambda event, including the verified JWT claims, into the request scope.
"""

import boto3
import pytest
from fastapi.testclient import TestClient

from api import aws as api_aws
from api import db, views
from api.main import app
from api.models import Photo
from tests.conftest import BUCKET, REGION, make_jpeg
from worker.process import process_upload

ALICE, BOB = "11111111-aaaa-4aaa-8aaa-111111111111", "22222222-bbbb-4bbb-8bbb-222222222222"


class SignedInAs:
    """ASGI wrapper that adds the event API Gateway would send for this user."""

    def __init__(self, app, user_id):
        self.app, self.user_id = app, user_id

    async def __call__(self, scope, receive, send):
        if self.user_id:
            claims = {"sub": self.user_id}
            scope["aws.event"] = {"requestContext": {"authorizer": {"jwt": {"claims": claims}}}}
        await self.app(scope, receive, send)


@pytest.fixture
def api(aws):
    fake_s3, table = aws  # the moto fixture from conftest.py
    api_aws.reset()  # make the API build its clients inside the fake AWS
    clients = {user: TestClient(SignedInAs(app, user)) for user in (ALICE, BOB, None)}
    yield clients, fake_s3, table
    api_aws.reset()


def make_trip(client, name="Lisbon weekend") -> str:
    response = client.post("/trips", json={"name": name})
    assert response.status_code == 201, response.text
    return response.json()["trip_id"]


def upload_and_process(client, s3, table, trip_id, data=None, content_type="image/jpeg") -> str:
    """Do what the browser and the worker do: presign, upload, process."""
    response = client.post(
        f"/trips/{trip_id}/uploads", json={"files": [{"content_type": content_type}]}
    )
    assert response.status_code == 201, response.text
    upload = response.json()["uploads"][0]
    key = upload["fields"]["key"]
    s3.put_object(Bucket=BUCKET, Key=key, Body=data or make_jpeg())
    assert process_upload(s3, table, BUCKET, key) == "processed"
    return upload["photo_id"]


# --- Auth ---------------------------------------------------------------------


def test_health_is_public(api):
    clients, _, _ = api

    assert clients[None].get("/health").json()["status"] == "ok"


def test_cors_preflight_succeeds_without_a_sign_in(api):
    # Bug 003: browsers send OPTIONS without the token before every call.
    clients, _, _ = api

    response = clients[None].options("/trips/33333333-cccc-4ccc-8ccc-333333333333/uploads")

    assert response.status_code == 204


def test_routes_need_a_signed_in_user(api):
    clients, _, _ = api

    assert clients[None].get("/trips").status_code == 401


# --- Trips --------------------------------------------------------------------


def test_create_and_list_trips(api):
    clients, _, _ = api
    make_trip(clients[ALICE])

    body = clients[ALICE].get("/trips").json()

    assert [t["name"] for t in body["trips"]] == ["Lisbon weekend"]
    assert body["trips"][0]["stats"]["photos"] == 0


@pytest.mark.parametrize("body", [{"name": "   "}, {"name": "x" * 81}, {}])
def test_invalid_trips_are_rejected(api, body):
    clients, _, _ = api

    assert clients[ALICE].post("/trips", json=body).status_code == 422


def test_a_trip_without_photos_has_no_dates(api):
    clients, _, _ = api
    trip_id = make_trip(clients[ALICE])

    trip = clients[ALICE].get(f"/trips/{trip_id}").json()["trip"]

    assert trip["start_date"] is None and trip["end_date"] is None


def test_trip_dates_run_from_the_earliest_photo_to_the_latest(api):
    clients, s3, table = api
    trip_id = make_trip(clients[ALICE])
    upload_and_process(clients[ALICE], s3, table, trip_id, make_jpeg(taken="2026:07:15 10:00:00"))
    upload_and_process(clients[ALICE], s3, table, trip_id, make_jpeg(taken="2026:07:12 09:00:00"))
    upload_and_process(
        clients[ALICE], s3, table, trip_id, make_jpeg(gps=None, taken=None)
    )  # no date

    trip = clients[ALICE].get(f"/trips/{trip_id}").json()["trip"]

    assert (trip["start_date"], trip["end_date"]) == ("2026-07-12", "2026-07-15")
    listed = clients[ALICE].get("/trips").json()["trips"][0]
    assert (listed["start_date"], listed["end_date"]) == ("2026-07-12", "2026-07-15")


def test_typed_dates_are_ignored(api):
    # Older versions let users type dates; a trip's dates now come only from
    # its photos. Old clients sending dates are not rejected, just ignored.
    clients, s3, table = api
    response = clients[ALICE].post(
        "/trips", json={"name": "Old app", "start_date": "2020-01-01", "end_date": "2020-12-31"}
    )
    assert response.status_code == 201
    trip_id = response.json()["trip_id"]
    assert response.json()["start_date"] is None
    # ...and dates stored on items by the old version do not show either.
    key = {"pk": f"USER#{ALICE}", "sk": f"TRIP#{trip_id}"}
    table.update_item(
        Key=key,
        UpdateExpression="SET start_date = :s",
        ExpressionAttributeValues={":s": "2020-01-01"},
    )
    upload_and_process(clients[ALICE], s3, table, trip_id, make_jpeg(taken="2026:07:14 18:30:00"))

    trip = clients[ALICE].get(f"/trips/{trip_id}").json()["trip"]

    assert (trip["start_date"], trip["end_date"]) == ("2026-07-14", "2026-07-14")


def test_rename_trip(api):
    clients, _, _ = api
    trip_id = make_trip(clients[ALICE])

    response = clients[ALICE].patch(f"/trips/{trip_id}", json={"name": "Porto too"})

    assert response.status_code == 200
    assert response.json()["name"] == "Porto too"
    assert clients[ALICE].patch(f"/trips/{trip_id}", json={"name": ""}).status_code == 422


def test_renaming_a_missing_trip_is_404(api):
    clients, _, _ = api

    response = clients[ALICE].patch(
        "/trips/33333333-cccc-4ccc-8ccc-333333333333", json={"name": "x"}
    )

    assert response.status_code == 404


def test_trips_are_listed_newest_first_by_their_photos(api):
    clients, s3, table = api
    # Created first, so only its photos' dates can put it at the top.
    newer = make_trip(clients[ALICE], name="Newer")
    older = make_trip(clients[ALICE], name="Older")
    upload_and_process(clients[ALICE], s3, table, older, make_jpeg(taken="2025:05:01 10:00:00"))
    upload_and_process(clients[ALICE], s3, table, newer, make_jpeg(taken="2026:07:14 10:00:00"))

    names = [t["name"] for t in clients[ALICE].get("/trips").json()["trips"]]

    assert names == ["Newer", "Older"]


def test_ids_that_are_not_uuids_are_rejected_before_any_lookup(api):
    clients, _, _ = api

    assert clients[ALICE].get("/trips/abc#PHOTO").status_code == 422


# --- Uploads and the full flow ------------------------------------------------


def test_uploaded_photo_appears_on_the_trip_with_pin_timeline_and_stats(api):
    clients, s3, table = api
    trip_id = make_trip(clients[ALICE])
    lisbon = upload_and_process(clients[ALICE], s3, table, trip_id)
    porto = upload_and_process(
        clients[ALICE],
        s3,
        table,
        trip_id,
        make_jpeg(gps=(41.1496, -8.6109), taken="2026:07:15 10:00:00"),
    )

    body = clients[ALICE].get(f"/trips/{trip_id}").json()

    assert [p["photo_id"] for p in body["photos"]] == [lisbon, porto]  # oldest first
    assert {pin["city"] for pin in body["pins"]} == {"Lisbon", "Porto"}
    assert [d["date"] for d in body["days"]] == ["2026-07-14", "2026-07-15"]
    assert body["trip"]["stats"] == {
        "photos": 2,
        "cities": 2,
        "countries": 1,
        "first_date": "2026-07-14",
        "last_date": "2026-07-15",
    }
    photo = body["photos"][0]
    assert "X-Amz-Signature" in photo["thumb_url"] and "/thumbs/" in photo["thumb_url"]
    listing = clients[ALICE].get("/trips").json()
    assert listing["stats"]["photos"] == 2
    assert all(pin["trip_ids"] == [trip_id] for pin in listing["pins"])


def test_photo_is_404_until_processed(api):
    clients, _, _ = api
    trip_id = make_trip(clients[ALICE])
    upload = (
        clients[ALICE]
        .post(f"/trips/{trip_id}/uploads", json={"files": [{"content_type": "image/jpeg"}]})
        .json()["uploads"][0]
    )

    assert clients[ALICE].get(f"/trips/{trip_id}/photos/{upload['photo_id']}").status_code == 404


@pytest.mark.parametrize(
    "files",
    [[], [{"content_type": "application/pdf"}], [{"content_type": "image/jpeg"}] * 51],
)
def test_invalid_upload_requests_are_rejected(api, files):
    clients, _, _ = api
    trip_id = make_trip(clients[ALICE])

    assert (
        clients[ALICE].post(f"/trips/{trip_id}/uploads", json={"files": files}).status_code == 422
    )


def test_daily_upload_limit(api, monkeypatch):
    clients, _, _ = api
    monkeypatch.setattr(db, "DAILY_UPLOAD_LIMIT", 3)
    trip_id = make_trip(clients[ALICE])
    files = {"files": [{"content_type": "image/jpeg"}] * 2}

    assert clients[ALICE].post(f"/trips/{trip_id}/uploads", json=files).status_code == 201
    assert clients[ALICE].post(f"/trips/{trip_id}/uploads", json=files).status_code == 429


# --- Ownership: Bob can never reach Alice's data ------------------------------


def test_other_users_data_is_invisible(api):
    clients, s3, table = api
    trip_id = make_trip(clients[ALICE])
    photo_id = upload_and_process(clients[ALICE], s3, table, trip_id)
    bob = clients[BOB]

    assert bob.get("/trips").json()["trips"] == []
    assert bob.get(f"/trips/{trip_id}").status_code == 404
    assert bob.get(f"/trips/{trip_id}/photos/{photo_id}").status_code == 404
    assert bob.patch(f"/trips/{trip_id}", json={"name": "mine"}).status_code == 404
    assert bob.delete(f"/trips/{trip_id}/photos/{photo_id}").status_code == 404
    assert bob.delete(f"/trips/{trip_id}").status_code == 404
    files = {"files": [{"content_type": "image/jpeg"}]}
    assert bob.post(f"/trips/{trip_id}/uploads", json=files).status_code == 404
    # ...and Alice's trip is untouched.
    assert clients[ALICE].get(f"/trips/{trip_id}").json()["trip"]["stats"]["photos"] == 1


# --- Deleting -----------------------------------------------------------------


def objects(s3) -> list[str]:
    return [o["Key"] for o in s3.list_objects_v2(Bucket=BUCKET).get("Contents", [])]


def test_delete_photo_removes_files_record_and_note(api):
    clients, s3, table = api
    trip_id = make_trip(clients[ALICE])
    photo_id = upload_and_process(clients[ALICE], s3, table, trip_id)
    key = {"pk": f"USER#{ALICE}", "sk": f"PHOTO#{trip_id}#{photo_id}"}
    table.update_item(
        Key=key, UpdateExpression="SET note = :n", ExpressionAttributeValues={":n": "hi"}
    )

    assert clients[ALICE].delete(f"/trips/{trip_id}/photos/{photo_id}").status_code == 204
    assert "Item" not in table.get_item(Key=key)
    assert not [k for k in objects(s3) if photo_id in k]


def test_delete_trip_removes_everything_and_late_worker_writes_nothing(api):
    clients, s3, table = api
    trip_id = make_trip(clients[ALICE])
    upload_and_process(clients[ALICE], s3, table, trip_id)
    # A second photo is uploaded but not processed yet when the trip is deleted.
    late = (
        clients[ALICE]
        .post(f"/trips/{trip_id}/uploads", json={"files": [{"content_type": "image/jpeg"}]})
        .json()["uploads"][0]["fields"]["key"]
    )

    # ...and a rejected file sits in quarantine (bug 005).
    bad = (
        clients[ALICE]
        .post(f"/trips/{trip_id}/uploads", json={"files": [{"content_type": "image/jpeg"}]})
        .json()["uploads"][0]["fields"]["key"]
    )
    s3.put_object(Bucket=BUCKET, Key=bad, Body=b"not a photo")
    assert process_upload(s3, table, BUCKET, bad) == "rejected"

    assert clients[ALICE].delete(f"/trips/{trip_id}").status_code == 204
    assert clients[ALICE].get(f"/trips/{trip_id}").status_code == 404
    assert not [k for k in objects(s3) if trip_id in k]  # incl. rejected/

    # The upload lands anyway (it was in flight), then the worker runs.
    s3.put_object(Bucket=BUCKET, Key=late, Body=make_jpeg())
    assert process_upload(s3, table, BUCKET, late) == "trip_gone"
    assert not [k for k in objects(s3) if trip_id in k]
    assert db.query_all(table, ALICE, "TRIP#") == []
    assert db.query_all(table, ALICE, "PHOTO#") == []


def test_delete_account_removes_all_data_and_the_sign_in(api, monkeypatch):
    clients, s3, table = api
    cognito = boto3.client("cognito-idp", region_name=REGION)
    pool = cognito.create_user_pool(PoolName="test", UsernameAttributes=["email"])["UserPool"]["Id"]
    monkeypatch.setenv("USER_POOL_ID", pool)
    api_aws.reset()
    user = cognito.admin_create_user(UserPoolId=pool, Username="alice@example.com")["User"]
    sub = next(a["Value"] for a in user["Attributes"] if a["Name"] == "sub")
    alice = TestClient(SignedInAs(app, sub))
    trip_id = make_trip(alice)
    upload_and_process(alice, s3, table, trip_id)
    bob_trip = make_trip(clients[BOB])

    assert alice.delete("/account").status_code == 204

    assert db.query_all(table, sub) == []
    assert not [k for k in objects(s3) if sub in k]
    assert cognito.list_users(UserPoolId=pool)["Users"] == []
    assert clients[BOB].get(f"/trips/{bob_trip}").status_code == 200  # others untouched


def test_city_pin_lists_its_neighbourhoods_most_photos_first():
    def photo(n, place, city="Barcelona"):
        return Photo(
            photo_id=str(n), trip_id="t", status="processed", place=place, city=city,
            country="Spain", country_code="ES", lat=41.4, lon=2.1,
        )  # fmt: skip

    photos = [photo(1, "Gracia"), photo(2, "Eixample"), photo(3, "Eixample"), photo(4, "Barcelona")]
    photos.append(photo(5, "Badalona", city="Badalona"))

    barcelona, badalona = views.pins(photos)

    assert (barcelona.city, barcelona.places) == ("Barcelona", ["Eixample", "Gracia"])
    assert (badalona.city, badalona.places) == ("Badalona", [])  # its own name is not repeated
