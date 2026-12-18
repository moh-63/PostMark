# PostMark

PostMark is an app made for travel lovers, memory makers, and anyone who likes
documenting special moments. Upload photos taken in separate countries, and
PostMark does everything: pinpoints where each photo was taken on a map,
recaps trips and counts stats. Your trips, Postmarked.

> Work in progress. Architecture diagram, demo, cost and security notes coming soon.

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
