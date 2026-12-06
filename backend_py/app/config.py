"""Settings, read once at startup.

Uses the same environment as the Express backend (backend/.env, then the
process environment), so both services see the same DATABASE_URL and
JWT_SECRET. Unlike Express in development, FastAPI never invents a random JWT
secret: tokens are issued by Express and must verify here, so a missing or
weak secret stops the service in every environment.
"""

from __future__ import annotations

import os
import re
from functools import lru_cache
from pathlib import Path

from dotenv import load_dotenv
from pydantic import BaseModel

REPO_ROOT = Path(__file__).resolve().parents[2]

# Same files, same precedence as backend/config/db.js (existing environment
# variables are never overridden).
load_dotenv(REPO_ROOT / "backend" / ".env")
load_dotenv()

JWT_MIN_LENGTH = 32
KNOWN_PUBLIC_JWT_VALUES = {
    "supersecretjwtkey_pyrolysis_erp_2026",
    "your_long_secure_random_jwt_secret_key_here",
}


class ConfigError(RuntimeError):
    pass


class Settings(BaseModel):
    database_url: str
    jwt_secret: str
    body_limit: int
    pg_max_pool: int
    cors_origins: list[str]
    serverless: bool


def parse_bytes(value: str) -> int:
    """Express/`bytes` style size: '100kb' → 102400 (units are powers of 1024)."""
    m = re.fullmatch(r"\s*(\d+(?:\.\d+)?)\s*(b|kb|mb|gb|tb|pb)?\s*", str(value), re.IGNORECASE)
    if not m:
        raise ConfigError(f"BODY_LIMIT is not a valid size: {value!r}")
    unit = (m.group(2) or "b").lower()
    power = ["b", "kb", "mb", "gb", "tb", "pb"].index(unit)
    return int(float(m.group(1)) * (1024 ** power))


def _jwt_secret() -> str:
    secret = (os.environ.get("JWT_SECRET") or "").strip()
    problem = None
    if not secret:
        problem = "JWT_SECRET is not set"
    elif secret in KNOWN_PUBLIC_JWT_VALUES:
        problem = "JWT_SECRET is a publicly known placeholder value"
    elif len(secret) < JWT_MIN_LENGTH:
        problem = f"JWT_SECRET must be at least {JWT_MIN_LENGTH} characters"
    if problem:
        raise ConfigError(
            f"{problem}. Refusing to start: the FastAPI service needs the same strong "
            "JWT_SECRET as the Express backend (backend/.env or the environment)."
        )
    return secret


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    database_url = os.environ.get("DATABASE_URL") or os.environ.get("POSTGRES_URL")
    if not database_url:
        raise ConfigError(
            "DATABASE_URL is not set. Pyrolysis ERP needs a PostgreSQL database (Neon in production; "
            "a Neon branch or local PostgreSQL for development). See backend/.env.example."
        )
    return Settings(
        database_url=database_url,
        jwt_secret=_jwt_secret(),
        body_limit=parse_bytes(os.environ.get("BODY_LIMIT") or "100kb"),
        pg_max_pool=int(os.environ.get("PG_MAX_POOL") or "10"),
        cors_origins=[o.strip() for o in (os.environ.get("CORS_ORIGINS") or "").split(",") if o.strip()],
        serverless=bool(os.environ.get("VERCEL")),
    )
