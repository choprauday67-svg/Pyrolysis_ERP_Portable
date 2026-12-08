"""Sign-in, registration and "who am I" — port of the removed
backend/routes/authRoutes.js and controllers/authController.js.

Mounted exactly where Express had it (four places):
  POST /api/auth/login, POST /api/auth/register, GET /api/auth/me
  POST /api/login,      POST /api/register,      GET /api/me
  POST /login,          POST /register           (bare aliases)

Security behaviour (unchanged):
  • Throttling (app/throttle.py): 5 failed sign-ins per email from one network,
    50 per email from any network or 20 per IP in 15 min → 429 + Retry-After
    (attempts recorded before the check, audit M6 / L1); 5 registrations per IP
    per hour.
  • Unknown emails are checked against a dummy hash, so the reply takes as long
    as for a real account (audit M5).
  • Password compared as typed, then trimmed (older accounts); failures are
    recorded; account status checked only after a correct password (403).
  • Public registration always creates an active Buyer; new passwords need
    10–128 characters.
  • Tokens: HS256, shared JWT_SECRET, {id, role, tv}, JWT_EXPIRES_IN (12h).
"""

from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, Request

from ..auth import RETIRED_ROLE_MESSAGE, RETIRED_ROLES, CurrentUser, get_current_user, normalize_role
from ..db import connection, transaction
from ..jsonutil import UNDEFINED, api_response, error_response, js_get, js_number, js_trim, js_truthy
from ..security import generate_token, hash_password, verify_dummy_password, verify_password
from ..sqlcompat import execute
from ..validation import LIMITS, check_new_password, clean_text, is_valid_email
from .. import throttle

log = logging.getLogger("pyrolysis.auth")


def _body(request: Request):
    body = request.state.body
    if body is UNDEFINED or body is None:
        raise TypeError("Cannot read the request body")  # Express: destructuring undefined threw
    return body


def register_user(request: Request):
    try:
        blocked = throttle.registration_blocked_for(request)
        if blocked:
            return throttle.too_many(blocked, "Too many registrations from this network. Please try again later.")

        body = _body(request)
        raw_name = ""
        for key in ("name", "fullName", "organization", "companyName", "username"):
            value = js_get(body, key)
            if js_truthy(value):
                raw_name = value
                break
        clean_name = js_trim(raw_name) if isinstance(raw_name, str) else ""
        email = js_get(body, "email")
        clean_email = js_trim(email).lower() if isinstance(email, str) else ""
        password = js_get(body, "password")

        if not clean_name or not clean_email or not js_truthy(password):
            return error_response(400, "Please provide full name / organization, email address, and password")
        password_error = check_new_password(password)
        if password_error:
            return error_response(400, password_error)
        name_value, name_error = clean_text(clean_name, field="Name", max=LIMITS["name"], required=True)
        if name_error:
            return error_response(400, name_error)
        if not is_valid_email(clean_email):
            return error_response(400, "Please provide a valid email address")

        with connection() as conn:
            existing = execute(conn, "SELECT id FROM users WHERE LOWER(TRIM(email)) = ?", [clean_email])
        if existing:
            return error_response(400, "An account with this email address already exists. Please sign in instead.")

        # Public registration ALWAYS creates a Buyer account.
        assigned_role = "Buyer"
        hashed = hash_password(password)
        with transaction() as conn:
            new_id = execute(conn, "INSERT INTO users (name, email, password, role, is_active) VALUES (?, ?, ?, ?, 1)",
                             [name_value, clean_email, hashed, assigned_role])["insertId"]
        throttle.record_registration(request, clean_email)
        token = generate_token(new_id, assigned_role, 0)
        return api_response({
            "success": True,
            "message": "Buyer account registered successfully",
            "token": token,
            "user": {"id": new_id, "name": name_value, "email": clean_email, "role": assigned_role, "is_active": 1},
        }, status_code=201)
    except Exception:
        log.exception("Registration error")
        return error_response(500, "Server error during registration")


def login_user(request: Request):
    try:
        body = _body(request)
        email, password = js_get(body, "email"), js_get(body, "password")
        if not js_truthy(email) or not js_truthy(password) or not isinstance(email, str) or not isinstance(password, str):
            return error_response(400, "Please provide email and password")

        clean_email = js_trim(email).lower()
        attempt_id, blocked = throttle.begin_login(request, clean_email)
        if blocked:
            return throttle.too_many(blocked, "Too many failed sign-in attempts. Please wait 15 minutes and try again.")

        with connection() as conn:
            users = execute(conn, "SELECT id, name, email, password, role, is_active, COALESCE(token_version, 0) AS token_version "
                                  "FROM users WHERE LOWER(TRIM(email)) = ?", [clean_email])
        user = users[0] if users else None

        # Compare as typed, then the trimmed form (what earlier versions compared).
        is_match = False
        if user:
            is_match = verify_password(password, user["password"])
            if not is_match and js_trim(password) != password:
                is_match = verify_password(js_trim(password), user["password"])
        else:
            verify_dummy_password(password)  # same bcrypt cost as a real account

        if not is_match:
            throttle.login_failed(attempt_id)
            return error_response(401, "Invalid credentials")
        throttle.forget_attempt(attempt_id)

        # Status only after a correct password, so the reply doesn't reveal accounts.
        if js_number(user["is_active"]) == 0 or user["is_active"] is False:
            return error_response(403, "Account is deactivated. Please contact an administrator.")

        throttle.clear_login_failures(clean_email)
        role = normalize_role(user["role"])
        if role in RETIRED_ROLES:
            return error_response(403, RETIRED_ROLE_MESSAGE)
        token = generate_token(user["id"], role, user["token_version"])
        return api_response({"success": True, "token": token,
                             "user": {"id": user["id"], "name": user["name"], "email": user["email"], "role": role}})
    except Exception:
        log.exception("Login error")
        return error_response(500, "Server error")


def get_me(user: CurrentUser = Depends(get_current_user)):
    try:
        with connection() as conn:
            rows = execute(conn, "SELECT id, name, email, role FROM users WHERE id = ?", [user.id])
        if not rows:
            return error_response(404, "User not found")
        me = rows[0]
        me["role"] = normalize_role(me["role"])
        return api_response({"success": True, "user": me})
    except Exception:
        log.exception("Get me error")
        return error_response(500, "Server error")


def make_router(prefix: str, with_me: bool = True) -> APIRouter:
    router = APIRouter(prefix=prefix)
    router.add_api_route("/login", login_user, methods=["POST"])
    router.add_api_route("/register", register_user, methods=["POST"])
    if with_me:
        router.add_api_route("/me", get_me, methods=["GET"])
    return router


routers = [make_router("/api/auth"), make_router("/api"), make_router("", with_me=False)]
