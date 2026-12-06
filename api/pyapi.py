"""Vercel Python function: serves the API prefixes migrated to FastAPI.

vercel.json rewrites those prefixes here (before the catch-all rule that
sends the rest of /api to the Express function in api/index.js).
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend_py"))

from app.main import app  # noqa: E402,F401  (Vercel serves the ASGI `app`)
