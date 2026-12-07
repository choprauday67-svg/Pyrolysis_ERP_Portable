"""Static frontend for a long-lived server (uvicorn, Docker). On Vercel the
same routing is done by vercel.json, so these routes are never reached there.

Since Phase 6 this serves the React build in web/dist (`npm run build` in
web/), or the folder named by the STATIC_ROOT environment variable.

  GET /assets/...        files under the build's assets/, else 404
  GET /<old page>.html   301 to its new portal screen (bookmarks keep working)
  GET /...               a file under the build, else index.html (SPA fallback;
                         React Router shows its own not-found page)
  GET /api/...           never served from here (the Express-style 404)

Dot-files are never served, and paths cannot leave the build folder. If the
build is missing, pages answer 503 with a short explanation.
"""

from __future__ import annotations

import os
from pathlib import Path

from fastapi import APIRouter, Request
from starlette.responses import FileResponse, RedirectResponse, Response

from .config import REPO_ROOT
from .errors import express_not_found_html

STATIC_ROOT = Path(os.environ["STATIC_ROOT"]).resolve() if os.environ.get("STATIC_ROOT") else REPO_ROOT / "web" / "dist"

# The classic frontend's pages, now screens of the React portal.
CLASSIC_REDIRECTS = {
    "/invoice.html": "/dashboard/invoices",
    "/reports.html": "/dashboard/reports",
    "/analytics.html": "/dashboard/analytics",
    "/customers.html": "/dashboard/customers",
    "/users.html": "/dashboard/users",
    "/index.html": "/",
}
router = APIRouter()


def _not_found(request: Request) -> Response:
    url = request.scope.get("state", {}).get("original_url", request.url.path)
    return Response(express_not_found_html(request.method, url), status_code=404,
                    media_type="text/html; charset=utf-8",
                    headers={"Content-Security-Policy": "default-src 'none'"})


def _file(path: Path, media_type: str | None = None) -> FileResponse:
    return FileResponse(path, media_type=media_type, headers={"Cache-Control": "public, max-age=0"})


def _resolve(url_path: str) -> Path | None:
    """The file or directory under STATIC_ROOT for a URL path, or None."""
    parts = [p for p in url_path.split("/") if p]
    if any(p.startswith(".") or "\\" in p or ":" in p for p in parts):
        return None
    candidate = STATIC_ROOT.joinpath(*parts).resolve()
    root = STATIC_ROOT.resolve()
    if candidate != root and root not in candidate.parents:
        return None
    return candidate if candidate.exists() else None


@router.api_route("/{full_path:path}", methods=["GET", "HEAD"], include_in_schema=False)
def frontend(full_path: str, request: Request):
    # The original (un-normalised) path: static files are case-sensitive.
    path = request.scope.get("state", {}).get("original_url", request.url.path).split("?", 1)[0]
    if path.startswith("/api/"):
        return _not_found(request)
    if path in CLASSIC_REDIRECTS:
        return RedirectResponse(CLASSIC_REDIRECTS[path], status_code=301)
    index_html = STATIC_ROOT / "index.html"
    if not index_html.is_file():
        return Response("The web frontend is not built. Run `npm ci && npm run build` in web/.", status_code=503,
                        media_type="text/plain; charset=utf-8")
    target = _resolve(path)
    if target is not None and target.is_file():
        return _file(target)
    if target is not None and target.is_dir():
        if not path.endswith("/"):
            query = request.url.query
            return RedirectResponse(path + "/" + (f"?{query}" if query else ""), status_code=301)
        index = target / "index.html"
        if index.is_file():
            return _file(index)
    if path.startswith("/assets/"):
        return _not_found(request)
    return _file(index_html)
