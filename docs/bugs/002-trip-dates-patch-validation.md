# Bug 002: editing one trip date could make a trip end before it starts

| | |
|---|---|
| Date | 13 Dec 2026 |
| Found during | Code review of PR 3 (trips API), branch `pr3-auth-api`, before it was deployed |
| Severity | Data integrity: invalid trip dates could be saved. Only the trip's owner could do it, to their own trip, so not a security issue. |
| Status | Fixed, with regression tests |

## What happened

`PATCH /trips/{id}` changes a trip's name or dates. It accepted a date that put
the trip's end before its start, as long as the request contained only **one**
of the two dates:

```
Saved trip:      start_date = 2026-07-10
PATCH body:      {"end_date": "2026-07-01"}
Response:        200 OK
Saved result:    start 2026-07-10, end 2026-07-01   <- ends 9 days before it starts
```

Sending both dates in one request was correctly rejected with 422.

## Why it matters

The pages trust these dates. The trip header would show "10 Jul – 1 Jul", the
trip list sorts by date, and any duration calculation (for example "9 days" on
a recap card) would come out negative. Rules about data should be enforced by
the server, because any client can send any request.

## Root cause

The rule "end date is not before start date" was only in the **request model**
(`api/models.py`):

```python
@model_validator(mode="after")
def end_after_start(self):
    if self.start_date and self.end_date and self.end_date < self.start_date:
        raise ValueError("the trip ends before it starts")
```

A request model only sees the request. For `POST /trips` that is the whole
trip, so the check was enough. For a partial update (`PATCH`) the other date
is already **in the database**, not in the request, so the condition
`self.start_date and self.end_date` was false and the check silently did
nothing.

In short: the validation compared the new data with itself, not with the data
it was changing.

## Fix

The check now also runs in the database write itself (`api/db.py`,
`update_trip`), as part of DynamoDB's condition expression:

```python
# Request changes only end_date: the saved start must not be after it.
"(attribute_not_exists(#start_date) OR #start_date <= :end_date)"

# Request changes only start_date: the saved end must not be before it.
"(attribute_not_exists(#end_date) OR #end_date >= :start_date)"
```

The API answers `422 The trip ends before it starts` and nothing is saved.

**Why in the write, not "read the trip, compare, then write":** a read-then-write
check has a race. Two PATCH requests at the same moment (for example a new
start date from a phone and a new end date from a laptop) could each pass the
check against the old dates, and together still save an end before the start.
A DynamoDB condition is checked and applied in one atomic step, so this cannot
happen. It is the same technique the worker uses to make duplicate messages
harmless, and the upload quota uses for its counter.

Two details make it work:

- Dates are stored as ISO text (`YYYY-MM-DD`), which sorts in date order, so
  DynamoDB can compare them as strings.
- `ReturnValuesOnConditionCheckFailure="ALL_OLD"`: when the condition fails,
  DynamoDB returns the stored item if there is one. No item means the trip
  does not exist (404); an item means the dates were out of order (422). No
  second read is needed.

## Tests added (`tests/test_api.py`)

Written before the fix, and failing (200 instead of 422) until it was in place:

- Only `end_date` sent, before the saved `start_date` → 422, nothing changed.
- Only `start_date` sent, after the saved `end_date` → 422, nothing changed.
- Both saved, only `end_date` changed to before the start → 422.
- `end_date` equal to the saved `start_date` (a one-day trip) → 200.
- Same PATCH on a trip that does not exist → still 404.

## What I learned

- Validation in a request model checks the **shape of a request**. Rules that
  involve stored data (partial updates, uniqueness, limits) must be checked
  against that data.
- When a check and a write are separate steps, ask "what if two requests
  arrive at once?" If the database can do the check as part of the write, use
  it.
- Write the failing test first. It proves the bug is real, and it proves the
  fix fixes it.
