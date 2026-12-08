"""FastAPI application: the Pyrolysis ERP API (the whole backend since Phase 5, step 8).

Run locally:  python -m uvicorn app.main:app --port 5000 --no-server-header
It serves /api/* and, outside Vercel, the static frontend (app/frontend.py).
On Vercel it is the function api/pyapi.py, and vercel.json serves frontend/.
"""

from __future__ import annotations

import logging
import os
import re
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import Response

from .config import get_settings
from .errors import ApiError, express_not_found_html
from .jsonutil import api_response, error_response
from . import frontend, market, runtime
from .middleware import BodyMiddleware, SecurityMiddleware
from .routers import (analytics, auth, batches, bookings, customers, dashboard, expenses, inventory, invoices,
                      market_trends, payroll, rates, reports, sales, settings, suppliers, users, workers)

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("pyrolysis.api")


def startup_tasks_enabled() -> bool:
    """Startup work runs only in a long-lived server: never on Vercel (as with
    Express, which ran it only when server.js was started directly), and not
    when a harness sets DISABLE_STARTUP_TASKS=true."""
    return not get_settings().serverless and os.environ.get("DISABLE_STARTUP_TASKS") != "true"


@asynccontextmanager
async def lifespan(app: FastAPI):
    enabled = startup_tasks_enabled()
    if enabled:
        runtime.test_connection()   # raises → the server does not start
        runtime.seed_demo_users()   # only with SEED_DEMO_USERS=true, never in production
        # Phase 6: prices shown to users are the rates the Admin sets
        # (/api/rates). The random market simulator is off unless asked for.
        if os.environ.get("MARKET_SIMULATION") == "true":
            market.service.start(market.INTERVAL_SECONDS)
    try:
        yield
    finally:
        if enabled:
            market.service.stop()


_ID_RE = re.compile(r"[0-9]{1,18}")


def numeric_path_ids(request: Request) -> None:
    """Audit L3: a record id in the path (any `…_id` parameter) must be a whole
    number; anything else is a 400 instead of a database cast error (500)."""
    for name, value in request.path_params.items():
        if name.endswith("_id") and not _ID_RE.fullmatch(str(value)):
            raise ApiError(400, "Invalid id")


def create_app() -> FastAPI:
    cfg = get_settings()  # fails fast without DATABASE_URL / a strong JWT_SECRET

    # No /docs, /redoc or /openapi.json: Express exposed no such routes.
    app = FastAPI(title="Pyrolysis ERP API", docs_url=None, redoc_url=None,
                  openapi_url=None, redirect_slashes=False, lifespan=lifespan)

    for router in (customers.router, suppliers.router, expenses.router, rates.router, settings.router,
                   inventory.router, sales.router, batches.batches_router, batches.production_router,
                   users.router, invoices.router, bookings.router, dashboard.router, analytics.router,
                   reports.router, market_trends.router, workers.router, payroll.router, *auth.routers):
        app.include_router(router, dependencies=[Depends(numeric_path_ids)])

    @app.api_route("/api/health", methods=["GET", "HEAD"], include_in_schema=False)
    def health():
        return api_response({"status": "OK", "routes": "ACTIVE", "db": "PostgreSQL"})

    # Last: static files and the SPA fallback (local server / Docker only).
    app.include_router(frontend.router)

    @app.exception_handler(ApiError)
    async def api_error(request: Request, exc: ApiError):
        return error_response(exc.status_code, exc.message)

    @app.exception_handler(StarletteHTTPException)
    async def http_error(request: Request, exc: StarletteHTTPException):
        if exc.status_code in (404, 405):
            # Express answers an unknown path or method with its 404 page.
            url = request.scope.get("state", {}).get("original_url", request.url.path)
            return Response(
                express_not_found_html(request.method, url),
                status_code=404,
                media_type="text/html; charset=utf-8",
                headers={"Content-Security-Policy": "default-src 'none'"},
            )
        return error_response(exc.status_code, "Internal Server Error" if exc.status_code >= 500
                              else (exc.detail if isinstance(exc.detail, str) else "Request failed"))

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        # Handlers validate input themselves with the Express messages; this only
        # fires on a programming error, which Express would report as a 500.
        log.error("Unexpected request validation error: %s", exc.errors())
        return error_response(500, "Internal Server Error")

    # add_middleware wraps: the last one added runs first.
    app.add_middleware(BodyMiddleware, limit=cfg.body_limit)
    if cfg.cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=cfg.cors_origins,
            allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
            allow_headers=["Content-Type", "Authorization"],
            allow_credentials=False,
        )
    app.add_middleware(SecurityMiddleware)
    return app


app = create_app()
