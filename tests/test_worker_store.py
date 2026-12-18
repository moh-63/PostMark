"""Bug 004: transaction conflicts between photos of the same trip.

moto cannot simulate DynamoDB transaction conflicts, so these tests use a
fake client that fails the first N calls the way DynamoDB does. The real
behaviour was reproduced against AWS (docs/bugs/004).
"""

from types import SimpleNamespace

import pytest
from botocore.exceptions import ClientError

from worker import store


def cancelled(*reasons):
    return ClientError(
        {
            "Error": {"Code": "TransactionCanceledException", "Message": "cancelled"},
            "CancellationReasons": [{"Code": r} for r in reasons],
        },
        "TransactWriteItems",
    )


class FlakyTable:
    """A table whose transactions fail with the given errors, then succeed."""

    def __init__(self, *errors):
        self.errors = list(errors)
        self.calls = 0
        self.name = "test-table"
        self.meta = SimpleNamespace(client=SimpleNamespace(transact_write_items=self._transact))

    def _transact(self, TransactItems):
        self.calls += 1
        if self.errors:
            raise self.errors.pop(0)


KEY = store.photo_key("u", "t", "p")
ATTRS = {"photo_id": "p", "trip_id": "t", "status": "processed"}


@pytest.fixture(autouse=True)
def no_waiting(monkeypatch):
    pauses = []
    monkeypatch.setattr(store, "_sleep", pauses.append)
    return pauses


def test_conflicts_are_retried_until_the_save_succeeds(no_waiting):
    conflict = cancelled("TransactionConflict", "None")
    table = FlakyTable(conflict, conflict)

    assert store.save_result(table, KEY, ATTRS, "etag") == store.SAVED
    assert table.calls == 3
    assert len(no_waiting) == 2  # paused before each retry


def test_pauses_grow_and_stay_small(no_waiting):
    table = FlakyTable(*[cancelled("TransactionConflict", "None")] * (store.CONFLICT_ATTEMPTS - 1))

    store.save_result(table, KEY, ATTRS, "etag")

    limits = [store.CONFLICT_BASE_DELAY * 2**n for n in range(1, store.CONFLICT_ATTEMPTS)]
    assert all(0 <= pause <= limit for pause, limit in zip(no_waiting, limits, strict=True))
    assert sum(limits) < 5  # never close to the 60 s Lambda timeout


def test_endless_conflicts_end_up_with_sqs(no_waiting):
    table = FlakyTable(*[cancelled("None", "TransactionConflict")] * 10)

    with pytest.raises(ClientError):
        store.save_result(table, KEY, ATTRS, "etag")
    assert table.calls == store.CONFLICT_ATTEMPTS


def test_deleted_trip_and_duplicates_are_not_retried(no_waiting):
    assert (
        store.save_result(FlakyTable(cancelled("ConditionalCheckFailed", "None")), KEY, ATTRS, "e")
        == store.TRIP_GONE
    )
    assert (
        store.save_result(FlakyTable(cancelled("None", "ConditionalCheckFailed")), KEY, ATTRS, "e")
        == store.DUPLICATE
    )
    assert no_waiting == []
