"""Authentication and RBAC — a port of backend/middleware/auth.js.

The token proves identity only. Role and active status come from the
database on every request, and the token's `tv` claim must equal
users.token_version (bumped on role, status or password change). Messages and
status codes are identical to Express.
"""

from __future__ import annotations

import logging
import math
from dataclasses import dataclass, field
from typing import Any, Callable

import jwt
from fastapi import Depends, Request
from sqlalchemy import text

from .config import get_settings
from .db import connection
from .errors import ApiError
from .jsonutil import js_string, js_trim, js_truthy, pg_param

log = logging.getLogger("pyrolysis.auth")

ADMIN = "Admin"

# Phase 6: the Production Employee role is retired. Plant work (batches,
# inventory, stock-outs) is Admin-only. Accounts that still carry the role
# cannot sign in (routers/auth.py) and existing sessions end on the next
# request; no data is changed — an Admin can deactivate or re-role them.
RETIRED_ROLES = frozenset({"Production Employee"})
RETIRED_ROLE_MESSAGE = "This account type is no longer in use. Please contact an administrator."


def normalize_role(role: Any) -> Any:
    if not js_truthy(role):
        return "Buyer"
    r = js_trim(js_string(role)).lower()
    if r == "admin":
        return "Admin"
    if r in ("production employee", "production_employee", "employee", "worker"):
        return "Production Employee"
    if r == "accountant":
        return "Accountant"
    if r in ("buyer", "customer"):
        return "Buyer"
    return role


def _js_number(value: Any) -> float:
    """JavaScript Number(value) for the JSON types a token claim can hold."""
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if isinstance(value, (int, float)):
        return float(value)
    if value is None:
        return 0.0
    if isinstance(value, str):
        s = value.strip()
        if s == "":
            return 0.0
        try:
            return float(s)
        except ValueError:
            return math.nan
    if isinstance(value, list):
        if not value:
            return 0.0
        if len(value) == 1:
            return _js_number(value[0] if not isinstance(value[0], bool) else str(value[0]).lower())
    return math.nan


@dataclass
class CurrentUser:
    id: int
    role: str
    claims: dict = field(default_factory=dict)


USER_SQL = text(
    "SELECT id, role, COALESCE(is_active, 1) AS is_active, "
    "COALESCE(token_version, 0) AS token_version FROM users WHERE id = :id"
)


def get_current_user(request: Request) -> CurrentUser:
    """`protect`: 401 for a missing/invalid token or account, 503 if the lookup fails."""
    header = request.headers.get("authorization")
    if not header or not header.startswith("Bearer "):
        raise ApiError(401, "Not authorized, no token")
    token = header.split(" ")[1]

    try:
        claims = jwt.decode(
            token,
            get_settings().jwt_secret,
            algorithms=["HS256"],
            # jsonwebtoken checks exp/nbf but not iat or aud (unless asked).
            options={"verify_aud": False, "verify_iat": False},
        )
    except Exception:
        raise ApiError(401, "Invalid or expired token")

    try:
        with connection() as conn:
            row = conn.execute(USER_SQL, {"id": pg_param(claims.get("id"))}).mappings().first()
    except Exception as err:  # database unreachable, bad id type, …
        log.error("Auth lookup error: %s", err)
        raise ApiError(503, "Authentication service unavailable")

    if row is None:
        raise ApiError(401, "Account no longer exists")
    if int(row["is_active"]) == 0:
        raise ApiError(401, "Account is deactivated. Please contact an administrator.")
    tv = claims.get("tv")
    if _js_number(tv if tv else 0) != float(row["token_version"]):
        raise ApiError(401, "Session expired. Please sign in again.")

    role = normalize_role(row["role"])
    if role in RETIRED_ROLES:
        raise ApiError(401, RETIRED_ROLE_MESSAGE)
    user = CurrentUser(id=int(row["id"]), role=role, claims=claims)
    request.state.user = user
    return user


def require_roles(*roles: str) -> Callable[..., CurrentUser]:
    """`authorize(...roles)`: Admin always passes."""
    allowed = [normalize_role(r) for r in roles]

    def dependency(user: CurrentUser = Depends(get_current_user)) -> CurrentUser:
        role = normalize_role(user.role)
        if role == ADMIN:
            return user
        if role not in allowed:
            raise ApiError(403, f"Role '{role}' is not authorized to access this resource")
        return user

    return dependency


def require_admin(user: CurrentUser = Depends(get_current_user)) -> CurrentUser:
    """`admin`: Admin only."""
    if normalize_role(user.role) != ADMIN:
        raise ApiError(403, "Not authorized as an Admin")
    return user
