# Bug 004: photos of the same trip collided, and some took 6 minutes to appear

| | |
|---|---|
| Date | 14 Dec 2026 |
| Found during | Browser end-to-end test of the deployed site (PR 4). Introduced in PR 3. |
| Severity | High for real use: a large upload into one trip would have delayed many photos by 6 minutes, and some could have ended in the dead-letter queue. No data was lost. |
| Status | Fixed; reproduced and verified against real DynamoDB |

## What happened

One browser test run timed out waiting for 4 uploaded photos. Three were
processed within a second; the fourth appeared **6 minutes** later. The next
run passed, so at first it looked like flakiness.

The S3 timestamps showed the gap was exactly 6 minutes, which is the SQS
visibility timeout (6 × the 60 s function timeout). That meant the first
attempt failed and SQS redelivered the message. The worker log had the error:

```
ERROR message failed
TransactionCanceledException: Transaction cancelled ... [TransactionConflict, None]
  worker/store.py, in save_result: client.transact_write_items(...)
```

## Root cause

PR 3 made the worker save each photo in a DynamoDB **transaction** with two
parts:

1. `ConditionCheck`: the trip's `TRIP#{trip_id}` item still exists (so a trip
   deleted mid-processing never gets a photo back), and
2. `Update`: write the photo's attributes.

Every photo of a trip checks **the same** `TRIP#` item. When two workers save
photos of the same trip at the same moment, their transactions touch the same
item, and DynamoDB cancels one of them with `TransactionConflict`. The other
photo's write is unaffected; the trip item is not hot for normal reads or
writes, only for overlapping transactions.

The code treated any unknown cancellation as temporary and re-raised it, so
SQS retried the message. That was safe but slow: the retry came only after the
6-minute visibility timeout. With `maxReceiveCount = 3`, a photo that
conflicted three times in a row would have gone to the dead-letter queue.

It became likely after the performance tuning raised the worker concurrency to
5: a normal upload of one trip runs up to 5 saves into the same trip at once.

### Why no test caught it

- The unit tests (moto) process photos one at a time, and moto does not
  simulate transaction conflicts.
- The benchmark uploads photos spread over tens of seconds, so saves rarely
  overlap by chance.
- The browser test uploads 4 photos at once into one trip: enough to collide
  now and then.

## Reproduction

`repro_conflict.py` called the worker's own `save_result` from 20 threads at
once, against the real table, for 20 photos of one trip:

```
before the fix:  13 x TransactionConflict, 7 x saved   (3 runs: 12-13 of 20 failed)
after the fix:   20 x saved                            (5 runs: 100 of 100 saved)
```

## Fix

`worker/store.py`, `save_result`: a cancelled transaction whose reasons include
`TransactionConflict` is **retried immediately**, up to 6 attempts, with
**exponential backoff and jitter**. Before each retry the worker sleeps a
random time between 0 and 0.1, 0.2, 0.4, 0.8 and 1.6 s.

- **Why retry at once:** a conflict lasts only as long as the other
  transaction (milliseconds), so waiting 6 minutes for SQS was far too long.
- **Why jitter:** without randomness, two colliding workers would retry at the
  same instant and collide again. Random pauses spread them apart.
- **Why a limit:** the worst case is about 3 s of waiting, well inside the 60 s
  Lambda timeout. If it still conflicts after that, the error goes to SQS as
  before, and SQS with the DLQ remains the safety net.
- **Unchanged:** "trip deleted" and "duplicate message" are final answers and
  are never retried.

Considered and rejected: dropping the trip check. It is what guarantees a
deleted trip cannot get photos back (see PR 3), and the conflict is cheap to
handle.

## Tests added (`tests/test_worker_store.py`)

A fake client fails like DynamoDB does (moto cannot):

- Two conflicts, then success → saved, 3 calls, 2 pauses.
- Pauses grow and stay within their limits; the total stays far below the
  Lambda timeout.
- Endless conflicts → after 6 attempts the error is raised, for SQS to retry.
- "Trip deleted" and "duplicate" are returned at once, with no retry.

After deploying, the browser end-to-end test passed all 26 checks.

## Also fixed while investigating

The test harness deleted only the Cognito user when a run failed, leaving that
user's photos and records behind (15 objects, 11 items). The cleanup now signs
in as the test user and calls `DELETE /account`, the same path a real user
takes, so a failed run leaves nothing behind.

## What I learned

- A "flaky" test is a bug report until proven otherwise. The exact 6-minute
  gap pointed straight at the SQS visibility timeout.
- Transactions that all touch one shared item serialise on it. Under
  concurrency, conflicts are normal and must be retried with backoff and
  jitter.
- Raising concurrency (the PR 2 tuning) changes behaviour as well as speed.
  The benchmark measured speed but did not check that every photo succeeded
  first time.
- Logging the full exception (with `logger.exception`) is what made this a
  ten-minute diagnosis instead of a guess.
