# PostMark tech stack

Status: **decided, 13 Dec 2026**, checked against one rule: the choices a sensible engineering team would make, neither overengineered nor too basic. Change this file before changing the stack.

Each choice says what was picked, **why** (the argument to give graders), and the **trade-off** (what was given up, and what was considered instead).

## Guiding principle

**Pick what a sensible small engineering team would pick for an app this size: not overengineered, not a toy.** In practice that means three tests for every choice:

1. **Does it solve a problem PostMark actually has?** (If not, it's overengineering: Kubernetes, microservices, a GraphQL layer, a state library for 9 pages.)
2. **Would a team regret leaving it out?** (If yes, leaving it out is too basic: no tests, AWS keys pasted into CI, no cache-busting, no alarms, hand-rolled auth.)
3. **Is it the standard, boring tool for the job?** Standard tools are easier to defend, document and hire for.

The stack is also **serverless, pay-per-use and inside the AWS free tier**, because the load is tiny and spiky (a few users uploading in bursts). Section 0 shows, for each major area, what would be too much, what would be too little, and what was chosen.

---

## 0. The middle-ground check

| Area | Too basic (rejected) | Overengineered (rejected) | Chosen: the logical middle |
|---|---|---|---|
| Compute | One EC2 server running everything | Containers on ECS/EKS, microservices | **Two Lambdas** (API + worker): one per job, scales to zero, free tier |
| Upload pipeline | Process the photo inside the upload request (slow, times out, no retries) | Step Functions, Kinesis, event bus fan-out | **S3 → SQS → worker** with retries and a dead-letter queue. SQS (rather than S3 calling Lambda directly) adds retries, batching and a DLQ for free |
| Database | JSON files in S3 | Aurora/RDS cluster, or Postgres + DynamoDB together | **One DynamoDB table**, keyed by user, on-demand billing. Every query is "my trips / my photos", which is exactly what key lookups do well |
| API | Raw Lambda handlers parsing JSON by hand | GraphQL, API versioning, an SDK | **FastAPI** behind HTTP API Gateway: validation and docs for free |
| Auth | Own username/password table and JWT code | Custom OAuth server, social logins, MFA policies | **Cognito** + the gateway's JWT authorizer |
| Geocoding | Store raw coordinates only | Paid geocoding API with keys, caching and quotas | **Offline library** in the worker |
| Frontend | Hand-copied scripts from CDNs, no build | React/Next.js, a router, a state library, SSR | **Vite + plain JS, one HTML file per page** (decided) |
| Infrastructure | Clicking in the AWS console | Terraform modules, workspaces, multiple accounts | **Terraform**, one root, files split by area, remote state |
| Environments | Only on the laptop | dev, staging and prod accounts | **LocalStack locally + one deployed AWS environment**; an `env` variable in Terraform so a second one is a copy, not a rewrite |
| Tests | Manual clicking | 90% coverage targets, contract tests, load-test suites | **Unit tests for the logic that matters** (validation, EXIF, idempotency, owner checks), moto for AWS, one end-to-end smoke test |
| CI/CD | Deploying from the laptop | Multi-stage pipelines with manual approvals and canaries | **GitHub Actions**: check every push, deploy `main` with an OIDC role |
| Monitoring | Reading logs only when something breaks | Dashboards, X-Ray tracing, paging | **JSON logs + 6 alarms** (Lambda errors, worker failures, API 5xx, DLQ not empty, stuck queue) and a budget alert, emailed via SNS |
| Dependencies | Never updated | Renovate with auto-merge rules | **Dependabot** weekly PRs (pip, npm, GitHub Actions, Terraform), checked by CI |

Things deliberately **left out**, and why a reviewer should accept that: VPC and NAT gateway (cost, nothing private to reach), caching layer like ElastiCache (no hot reads), TypeScript (learning cost in 4 weeks), a type checker for Python (tests cover the risky parts), X-Ray tracing (two Lambdas, logs are enough), multi-region (a demo). Each is listed in the README's "what I'd change at scale" section.

---

## 1. Frontend

| Area | Choice | Why | Trade-off / alternative |
|---|---|---|---|
| Build tool (decided 13 Dec) | **Vite 8, multi-page mode, plain JavaScript (no framework)** | Keeps the "no framework" decision and the 9 HTML pages in `PAGES.md`, but adds the useful parts of a build: npm packages, a dev server with live reload, and fingerprinted file names (`app.3f9c1.js`) so CloudFront can cache files for a year and a deploy never serves stale code. | Adds one build step (`npm run build`) and a `node_modules` folder. Alternatives: no build at all (simplest, but libraries come from a CDN or are copied by hand, and every deploy needs a CloudFront invalidation), or React/Svelte (more to learn, little benefit for 9 mostly static pages). |
| Language | **JavaScript (ES modules)**, `// @ts-check` + JSDoc where helpful | No extra language to learn in 4 weeks; editor still catches many type mistakes. | TypeScript would catch more bugs but adds a compile step and syntax to learn. |
| Pages and routing | **One HTML file per page; IDs in the URL** (`trip.html?id=…`) | No router library: the browser already routes between files. Refresh and the back button just work, and each page is easy to test alone. | Page changes are full reloads (fine for this app). A single-page app router would only matter for app-like transitions. |
| State | **No state library.** Each page loads its own data; shared code lives in small modules: `api.js` (fetch + token), `auth.js`, `config.js` | The state is small (one trip, its photos). Less code to explain. | If pages started sharing lots of live data, a small store would be needed. |
| Map (changed 21 Dec) | **3D globe: three.js 0.188 + topojson-client + world-atlas (countries-50m)**, replacing Leaflet 1.9 + OpenStreetMap tiles | A white globe with grey ocean and vector borders fits a travel journal better than a street map, and it needs no tile server: no third-party requests, no tile usage policy, and the CSP no longer allows any outside image host. three.js is the standard WebGL library; OrbitControls gives drag, pinch and zoom. The globe code and country data load only on the two pages that show it. | Heavier than Leaflet on those pages (about 145 KB of JS and 243 KB of country data gzipped, fetched once and cached, versus about 50 KB of JS and CSS plus map tiles while browsing), and it needs WebGL: without it the page shows the same pins as a list. |
| Grouping pins | **One pin per city from the API, clustered on the client by zoom** (`frontend/src/globe/pins.js`, unit tested) | The API returns "Lisbon, 14 photos"; on the globe, nearby cities merge into one counted pin when zoomed out and split apart when zoomed in, so pins never pile up. Pins on the far side fade out at the horizon and cannot be clicked. | Clustering is a few lines of pure maths here; a library was not worth it. |
| Sign-in UI (decided 13 Dec) | **Custom `login.html` using `aws-amplify/auth` (v6, auth module only)** | Keeps the designed sign-in page. The library does Cognito's secure password protocol (SRP), sign-up, email-code confirmation and token refresh, so no auth code is hand-written. | About a 60-100 KB library. Alternative: Cognito managed login (hosted page, least code and most secure, but it leaves the PostMark design for a Cognito-styled page). |
| Icons | **Lucide** (`lucide` npm package) | Already chosen in `DESIGN.md`; only the icons used are bundled. | — |
| Fonts | **Self-hosted** Fraunces (variable), Karla, IBM Plex Mono via `@fontsource` packages | No request to Google from users' browsers (privacy, a strict Content-Security-Policy, works offline in dev). | Done in PR 4: the Google Fonts `@import` is gone from `tokens.css`. |
| Security headers (PR 4) | **CloudFront response headers policy**: CSP (`script-src 'self'`, `style-src 'self'`, only our API, Cognito and the photos bucket), HSTS, `nosniff`, `frame-ancestors 'none'` | Defence in depth on top of `textContent`: injected text could neither run scripts nor send data elsewhere. No inline styles anywhere, so `style-src` needs no `'unsafe-inline'`. | The API is allowed by its regional wildcard (`*.execute-api.eu-north-1.amazonaws.com`): naming it exactly would create a Terraform cycle with the API's CORS settings. |
| Notes and text | Show user text with `textContent`, never `innerHTML` | Blocks script injection (XSS) through notes or place names. | — |
| Tests | **Vitest** (unit tests for `api.js`, date/stat formatting, note length) + **one Puppeteer end-to-end test** (sign in → upload → pin appears), run against the live site after every deploy | Vitest uses the same Vite config, so it is zero setup. One end-to-end test is the demo GIF, automated. | No visual regression testing. |
| Thumbnail delivery (changed 13 Dec, PR 3) | **S3 presigned GET URLs, valid 1 hour**, signed by the API for each photo it returns | Private by default with no extra parts: signing is a local computation, and only the owner's API response contains the URLs. CloudFront signed URLs would need a private signing key stored in SSM or Secrets Manager and key rotation. | No edge caching, and URLs change on every request so the browser cache helps less. At scale: CloudFront with signed cookies, listed in the README. |
| Hosting | **S3 + CloudFront** (decided), private bucket with Origin Access Control | HTTPS, global caching, the bucket is never public. Fingerprinted assets cached 1 year; HTML `no-cache`. | — |

## 2. Backend (Python)

| Area | Choice | Why | Trade-off / alternative |
|---|---|---|---|
| Python | **3.14 everywhere** (Lambda runtime, local venv, `pyproject.toml`, ruff target, CI) | Terraform already uses `python3.14`; Lambda supports it (added Nov 2025). One version everywhere means "works on my machine" = works in Lambda. | Newer than some libraries support; every pinned library ships 3.14 wheels. |
| CPU architecture | **arm64 (Graviton)** for both Lambdas | About 20% cheaper per GB-second than x86 and usually as fast; all our libraries ship arm64 wheels. | Must build packages for arm64 (see Packaging). |
| API framework | **FastAPI + Mangum** (decided) | FastAPI gives routing, request validation and automatic OpenAPI docs (`/docs`) that graders can click through. Mangum adapts API Gateway events to it. | Slightly bigger cold start than a bare handler (~0.5 s), fine for a demo. |
| Validation | **Pydantic v2 models** (comes with FastAPI) | Request and response shapes are declared once, e.g. `note: str = Field(max_length=2000)`; bad input becomes a 422 automatically. | — |
| Auth on the server | **API Gateway Cognito JWT authorizer** (decided) on the `$default` route, so every new route is private by default; only `/health`, `/docs` and `/openapi.json` are public. The API reads the user id (`sub`) from the verified claims | Token checking happens before the Lambda runs, so no auth code in Python. Every query is keyed by `sub`, so users only see their own data. | — |
| AWS access | **boto3 clients directly**, no ORM | DynamoDB access is a handful of calls; writing them by hand shows the conditional writes that make the worker idempotent. | PynamoDB would be shorter but hides the important parts. |
| Image processing | **Pillow 13 + pillow-heif** | Pillow reads EXIF and makes thumbnails; pillow-heif adds iPhone HEIC files, which the upload API already allows. | pillow-heif adds ~26 MB. If size gets tight, drop HEIC and accept JPEG/PNG only. |
| Reverse geocoding | **`reverse_geocode` (offline)** instead of `reverse_geocoder` | Same idea (GeoNames cities, no API key, no cost), but maintained (2025). The old `reverse_geocoder` is unmaintained since 2016 and its default multi-process mode fails inside Lambda. | Needs numpy + scipy (~155 MB unpacked). Worker measured at 183 MB unzipped, under Lambda's 250 MB limit. Raw results are adjusted in `worker/geocode.py`: a photo is grouped under a city when it is within that city's reach (which grows with its population) and in the same municipality, so Eixample is Barcelona but Badalona is its own city, and results over 50 km away are dropped (mid-ocean photos otherwise get a town 1,000 km away). Fallback: a Lambda container image (10 GB limit). |
| Worker sizing (measured) | **1,769 MB (one vCPU), at most 5 at once**, batches of 5 | Chosen by benchmark (README, Performance): 1,769 MB cuts HEIC time by a third for ~19% more compute; 3,008 MB adds 66% cost for little gain. 5 workers process 100 photos in 29 s and leave half the account's 10-Lambda concurrency limit for the API. | More workers need a concurrency limit increase from AWS. |
| Worker batch handling | **SQS partial batch responses** (`ReportBatchItemFailures`) written by hand | One bad photo does not make the whole batch retry; failures go to the DLQ after the retry limit. | AWS Lambda Powertools does this for you; not used, to keep the logic visible. |
| Logging | **stdlib `logging` + Lambda's built-in JSON log format** (`logging_config { log_format = "JSON" }` in Terraform). Log photo id and outcome; never note text, GPS or tokens | Structured logs you can filter in CloudWatch Logs Insights, with zero extra libraries. | AWS Lambda Powertools would add tracing and metrics helpers; more than two Lambdas need. |
| Dependencies | **pip + venv**, pinned `requirements.txt` per Lambda (`api/requirements.txt`, `worker/requirements.txt`) + `requirements-dev.txt` | Each Lambda ships only what it needs. pip is what most tutorials and graders know. | `uv` is faster and has lockfiles; a fine later switch. |
| Packaging | `scripts/build.sh` runs `pip install --platform manylinux_2_28_aarch64 --platform manylinux2014_aarch64 --only-binary=:all: --python-version 3.14 -t build/<fn>`, then copies our `.py` files; Terraform zips `build/<fn>` | Installs Linux arm64 wheels even on a Mac, with no Docker, so the zip works in Lambda. Both platform tags are needed: Pillow 13 only ships `manylinux_2_28`, older libraries only `manylinux2014`; Lambda's Amazon Linux 2023 runs both. | Built size: API 10 MB, worker 183 MB unzipped (limit 250 MB). The worker zip (56 MB) is over the 50 MB direct-upload limit, so Terraform uploads it to an artifacts bucket and Lambda loads it from S3. |
| Tests | **pytest** + **moto** (fake AWS in unit tests) + FastAPI `TestClient` + **pytest-cov** (report only, no coverage target); **LocalStack** for running the full pipeline locally | moto tests are fast and need no Docker, so CI runs them on every push; LocalStack proves S3 → SQS → worker → DynamoDB end to end before deploying. Tests focus on what can really break: validation, EXIF parsing, idempotency, owner checks, note survives reprocessing. | Two tools with separate jobs (moto = unit, LocalStack = local end to end, not in CI). |
| Lint and format | **ruff** (lint + `ruff format`), run by pre-commit and CI; **gitleaks** hook (already set up) | One fast tool for style and common bugs. | No type checker (mypy) for now. |

## 3. Infrastructure and delivery

| Area | Choice | Why | Trade-off / alternative |
|---|---|---|---|
| IaC | **Terraform 1.17 + AWS provider 6.x** (decided), `main.tf` split into files by area (`storage.tf`, `api.tf`, `worker.tf`, `auth.tf`, `cdn.tf`) | Everything reproducible and `terraform destroy` tears it down. | — |
| Terraform state | **S3 backend with `use_lockfile = true`** | CI and the laptop share one state; S3 native locking means no DynamoDB lock table. State stays out of git. | One small bucket created once by hand (or a tiny bootstrap). |
| CI/CD | **GitHub Actions**: lint + tests (Python and frontend) on every push; `terraform plan` on PRs; deploy on `main` | Every change is checked before it reaches AWS. | — |
| CI → AWS auth | **GitHub OIDC role** (no stored AWS keys) | Short-lived credentials, nothing secret in the repo or in GitHub secrets. Strong point for the security section. | One-time IAM setup. |
| Monitoring | **CloudWatch**: 6 alarms (Lambda errors for API and worker, worker failures, API 5xx, DLQ not empty, stuck queue) and a budget alert, sending email through one **SNS** topic | An alarm nobody receives is useless; SNS email is the smallest way to actually be told. | No dashboards or tracing (see section 0). |
| Dependency updates | **Dependabot** (pip, npm, GitHub Actions, Terraform), weekly | Image libraries parse untrusted files, so security updates matter; CI checks each update PR. | A few PRs a week to merge. |
| Environments | **LocalStack on the laptop + one AWS environment**; resource names include an `env` variable | Enough to develop free and demo for real. A second environment is a copy, not a rewrite. | No staging; acceptable for a demo with no real users. |
| Database layout | **One DynamoDB table, on-demand**, `pk = USER#{user_id}`, `sk = TRIP#{trip_id}`, `PHOTO#{trip_id}#{photo_id}` or `QUOTA#{date}` (daily upload counter, TTL). One Query returns a user's trips and photos together. The worker writes in a transaction: "trip still exists" + an `UpdateItem` of only its own attributes, conditioned on the file's ETag + processor version (idempotent, never overwrites the API's note, never resurrects a deleted trip) | All reads are per user, so one key lookup returns them; on-demand means no capacity planning. | Ad-hoc queries (e.g. "all photos in Spain across users") are not possible; not needed. |
| Region | **eu-north-1** (already in Terraform) | Low cost, low carbon. | — |

## 4. Version pins (checked 13 Dec 2026)

Python 3.14 · FastAPI 0.168 · Mangum 0.22 · Pydantic 2.14 · Pillow 13.0 · pillow-heif 1.9 · reverse_geocode 1.6.6 · numpy 2.5 · scipy 1.18 · pytest 9.2 · moto 5.2 · Terraform 1.17 · AWS provider 6.75 · Vite 8.4 · Vitest 5.1 · three.js 0.188 · topojson-client 3.1 · world-atlas 2.0 · aws-amplify 6.22
