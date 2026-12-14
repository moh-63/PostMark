# Bug 003: the browser could not call the API at all (CORS preflight got 401)

| | |
|---|---|
| Date | 14 Dec 2026 |
| Found during | First browser end-to-end test of the deployed site (PR 4), branch `pr4-frontend` |
| Severity | Critical for the web app: after signing in, every API call from the browser was blocked. Scripts and tests were unaffected, which is why it got this far. |
| Status | Fixed and verified in a real browser; a regression check was added to the smoke test |

## What happened

Signing in worked (that talks to Cognito directly), but the My trips page never
loaded. The browser console showed:

```
Access to fetch at 'https://…execute-api.eu-north-1.amazonaws.com/trips'
from origin 'https://d2ye42gdxk0jqk.cloudfront.net' has been blocked by CORS
policy: Response to preflight request doesn't pass access control check:
It does not have HTTP ok status.
```

Reproduced with curl:

```
OPTIONS /trips   Origin: https://d2ye42gdxk0jqk.cloudfront.net
HTTP/2 401
www-authenticate: Bearer
{"message":"Unauthorized"}
```

Even `OPTIONS /health`, a public route, returned 401.

## Background: what a preflight is

The site (`…cloudfront.net`) and the API (`…execute-api…amazonaws.com`) are
different origins. Before a cross-origin request that carries an
`Authorization` header or JSON, the browser first sends an `OPTIONS`
"preflight" request asking "may this origin send this method and these
headers?". Only if that answer is a 2xx status with the right
`Access-Control-Allow-*` headers does the browser send the real request.

The preflight **never contains the `Authorization` header**: the browser is
asking permission to send it.

## Root cause

The API Gateway routes were:

| Route | Authorizer |
|---|---|
| `GET /health`, `GET /docs`, `GET /openapi.json` | none |
| `$default` (everything else) | Cognito JWT |

No route matched `OPTIONS`, so every preflight fell into `$default`. The JWT
authorizer saw no token and answered 401, and the browser blocked the real
request.

`infra/api.tf` even had a comment claiming the opposite: "API Gateway answers
browser CORS preflight requests itself, before the authorizer". That is true
for an HTTP API **without** a protected catch-all route. With a `$default` route
that has an authorizer, preflights are routed and authorized like any other
request.

### Why no test caught it

- **pytest** calls FastAPI directly: no API Gateway, no authorizer, no CORS.
- **`smoke_test_api.py`** calls the real API, but from Python. Only browsers
  send preflights, so it never made one.
- Only a **real browser on the real origin** exercises CORS. That is what the
  end-to-end test did, on its first run.

## Fix (two steps, both needed)

1. **An `OPTIONS /{proxy+}` route with no authorizer** (`infra/api.tf`).
   - First attempt: a route with no integration, expecting API Gateway to
     answer it from the CORS configuration. It did not: preflights still got
     401. A route without an integration is effectively ignored, and the
     request still fell into `$default`.
   - Second attempt: the same route pointing at the Lambda integration. Now
     preflights skipped the authorizer, but FastAPI answered **405 Method Not
     Allowed**, because it had no `OPTIONS` handler. 405 is not a 2xx status,
     so the browser still blocked the request.
2. **A catch-all `OPTIONS` handler in FastAPI** (`api/main.py`) that returns
   `204 No Content`. API Gateway adds the CORS headers from its configuration.

Result:

```
OPTIONS /trips  Origin: https://d2ye42gdxk0jqk.cloudfront.net  -> 204, Access-Control-Allow-Origin: (the site)
OPTIONS /trips  Origin: https://evil.example                     -> 204, no Access-Control-Allow-Origin header
GET /trips      (no token)                                       -> 401
```

### Is this safe?

- **The allow-list still works.** A foreign origin gets a 204 but no
  `Access-Control-Allow-Origin` header, so its browser blocks the real request.
- **No data is exposed.** The `OPTIONS` handler returns an empty response and
  reads nothing.
- **Every real request is still checked.** Only `OPTIONS` skips the authorizer;
  `GET`, `POST`, `PATCH` and `DELETE` still go through `$default` and need a
  valid token.
- **Cost is negligible.** Each preflight is one short Lambda call, and browsers
  cache the answer for an hour (`max-age 3600`).

## Regression checks added

- `tests/test_api.py`: `OPTIONS` without a sign-in returns 204.
- `scripts/smoke_test_api.py`: sends a real preflight with the site's origin
  and checks for 204 and the right `Access-Control-Allow-Origin` header.
- Browser end-to-end test: 26 checks pass against the deployed site, with no
  CORS or CSP errors in the console.

## What I learned

- CORS is enforced by browsers only. Tests that do not run in a browser on the
  real origin cannot find CORS bugs, however thorough they are.
- A catch-all route with an authorizer also catches `OPTIONS`. "Secure by
  default" needs an explicit exception for preflights.
- Check assumptions written in comments. The wrong comment in `api.tf` described
  how I expected API Gateway to behave, not how it actually behaves.
- When a fix does not work, measure before trying the next one. Each attempt
  here was checked with curl, which showed exactly which layer answered (401
  from the authorizer, then 405 from FastAPI, then 204).
