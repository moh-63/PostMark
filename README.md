# PostMark

PostMark is an app made for travel lovers, memory makers, and anyone who likes
documenting special moments. Upload photos taken in separate countries, and
PostMark does everything: pinpoints where each photo was taken on a map,
recaps trips and counts stats. Your trips, Postmarked.

> Work in progress. Architecture diagram, demo, cost and security notes coming soon.

## How a photo is processed

1. The browser uploads straight to S3 (`uploads/{user}/{trip}/{photo}.jpg`) with a short-lived presigned POST.
2. S3 sends an "object created" event to an SQS queue.
3. The worker Lambda checks the file is a real image, reads EXIF time and GPS, finds the city offline, writes two thumbnails without EXIF (so no GPS leaks), and updates the photo's DynamoDB item.
4. Temporary failures are retried by SQS; after 3 tries the message moves to a dead-letter queue. A bad file is marked `rejected` and deleted.

Delivery is at-least-once, so the worker is idempotent: a conditional write keyed on the file's ETag makes a duplicate message a no-op, and the worker only updates its own attributes so it can never overwrite the user's journal note.

## Performance (measured 13 Dec 2026)

Measured in AWS with `scripts/benchmark_pipeline.py`, using 12 MP phone-sized photos (3.5 MB JPEG, 2.3 MB HEIC). Worker time per photo, warm:

| Change | JPEG | HEIC |
|---|---|---|
| Baseline (1 GB) | 668 ms | 1,916 ms |
| Decode JPEG at reduced size, small thumbnail made from the medium one | 402 ms | 1,888 ms |
| 1,769 MB memory (one full vCPU) | **318 ms** | **1,259 ms** |
| 3,008 MB (rejected: +66% cost for ~20% more speed) | 266 ms | 1,024 ms |

The first photo on a new worker container used to take 3 s extra, mostly loading the offline city data. That now happens during Lambda's init phase, so the first JPEG takes 630 ms (init itself is ~2.6 s, once per container).

Throughput: 100 photos (half HEIC) queued at once drain in **65 s with 2 workers** and **20 s with 5 workers** (4.9 photos/s). The worker runs 5 at most, leaving the rest of the account's 10 concurrent Lambdas for the API. In real use the upload from the phone is the slower part, and each pin appears as soon as its photo is done.

## Tech stack

Serverless on AWS: FastAPI on Lambda, S3 → SQS → worker Lambda, DynamoDB, Cognito, CloudFront, Terraform and GitHub Actions. See [STACK.md](STACK.md) for each choice and why it was made.

## Repo layout

| Folder      | What lives there                                        |
|-------------|---------------------------------------------------------|
| `api/`      | HTTP API (Lambda behind API Gateway)                    |
| `worker/`   | Async photo processor (Lambda triggered by SQS)         |
| `infra/`    | Terraform for all AWS resources ([infra/README.md](infra/README.md)) |
| `scripts/`  | `build.sh`: Lambda packages with Linux arm64 wheels     |
| `frontend/` | Vite + plain JavaScript pages, Leaflet map              |
| `tests/`    | pytest tests                                            |

## Local setup

```bash
brew install gitleaks              # secret scanner used by the commit hook
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements-dev.txt
pre-commit install                 # block commits that contain secrets
ruff check .
pytest
```

Deploying: see [infra/README.md](infra/README.md).

## Security considerations

_To be written (see project rules: no secrets in git, private-by-default photos,
GPS treated as sensitive)._
