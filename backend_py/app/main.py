"""FastAPI application: the migrated part of the Pyrolysis ERP API.

Run locally:  python -m uvicorn app.main:app --port 8000 --no-server-header
On Vercel it is served by api/pyapi.py. Express forwards the migrated
prefixes here (backend/middleware/fastapiProxy.js).
"""

from __future__ import annotations

import logging

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import Response

from .config import get_settings
from .errors import ApiError, express_not_found_html
from .jsonutil import error_response
from .middleware import BodyMiddleware, SecurityMiddleware
from .routers import (analytics, auth, batches, bookings, customers, dashboard, expenses, inventory, invoices, rates,
                      reports, sales, settings, suppliers, users)

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("pyrolysis.api")


def create_app() -> FastAPI:
    cfg = get_settings()  # fails fast without DATABASE_URL / a strong JWT_SECRET

    # No /docs, /redoc or /openapi.json: Express exposes no such routes.
    app = FastAPI(title="Pyrolysis ERP API", docs_url=None, redoc_url=None,
                  openapi_url=None, redirect_slashes=False)

    for router in (customers.router, suppliers.router, expenses.router, rates.router, settings.router,
                   inventory.router, sales.router, batches.batches_router, batches.production_router,
                   users.router, invoices.router, bookings.router, dashboard.router, analytics.router,
                   reports.router, *auth.routers):
        app.include_router(router)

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
