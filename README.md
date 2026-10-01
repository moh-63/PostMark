# Postmark

A travel photo journal. Upload phone photos; each one is processed asynchronously
(EXIF GPS + timestamp, thumbnails, reverse geocoding) and shown on a map and a
day-by-day timeline.

> Work in progress. Architecture diagram, demo, cost and security notes coming soon.

## Repo layout

| Folder      | What lives there                                        |
|-------------|---------------------------------------------------------|
| `api/`      | HTTP API (Lambda behind API Gateway)                    |
| `worker/`   | Async photo processor (Lambda triggered by SQS)         |
| `infra/`    | Terraform for all AWS resources                         |
| `frontend/` | Plain HTML/JS + Leaflet map                             |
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

## Security considerations

_To be written (see project rules: no secrets in git, private-by-default photos,
GPS treated as sensitive)._
