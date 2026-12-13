"""The API Lambda: one FastAPI app, adapted to API Gateway by Mangum.

Interactive docs are at /docs (public, so reviewers can browse the API).
"""

import logging

from fastapi import FastAPI
from mangum import Mangum

from api.config import APP_NAME
from api.routes import router

logging.getLogger().setLevel(logging.INFO)

app = FastAPI(
    title=f"{APP_NAME} API",
    summary="Trips, photos and uploads for the travel photo journal.",
    version="1.0.0",
)
app.include_router(router)


@app.get("/health", tags=["meta"])
def health():
    """Public liveness check (no sign-in), used by smoke tests and monitoring."""
    return {"status": "ok", "app": APP_NAME}


# lifespan="off": Lambda has no long-lived server start/stop to hook into.
handler = Mangum(app, lifespan="off")
