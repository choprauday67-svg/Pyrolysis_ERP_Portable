"""Vercel Python function: the whole API (FastAPI, backend_py/app).

vercel.json rewrites every /api path here; the React frontend is built by
vercel.json's buildCommand and served by Vercel's static hosting from
web/dist (the rewrites after the /api rule).
The Express function api/index.js was removed in Phase 5, step 8.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend_py"))

from app.main import app  # noqa: E402,F401  (Vercel serves the ASGI `app`)
