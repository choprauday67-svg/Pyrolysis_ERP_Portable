"""/api/users — user administration (Admin only). Port of the removed
backend/routes/userRoutes.js, controllers/userController.js and
models/userModel.js.

  GET    /api/users             {success, users}
  GET    /api/users/:id         {success, user} | 404
  POST   /api/users             201 {success, message, user} | 400
  PUT    /api/users/:id         {success, message, user} | 400 | 404
  PATCH  /api/users/:id/status  {success, message, user} | 400 | 404
  DELETE /api/users/:id         {success, message} | 400 | 404 | 409

Rules (unchanged):
  • Role, status or password changes bump users.token_version, which ends
    every existing session of that user.
  • An admin cannot remove their own Admin role, deactivate or delete
    themselves.
  • Users with orders or verified payments can't be deleted (409, H6).
  • Passwords are never returned.
"""

from __future__ import annotations

import logging
from typing import Any

from fastapi import APIRouter, Depends, Request

from ..auth import CurrentUser, normalize_role, require_admin
from ..db import connection, transaction
from ..jsonutil import UNDEFINED, api_response, error_response, js_get, js_number, js_string, js_trim, js_truthy
from ..security import hash_password
from ..sqlcompat import execute, sqlstate
from ..validation import LIMITS, check_new_password, clean_text, is_valid_email

log = logging.getLogger("pyrolysis.users")
router = APIRouter(prefix="/api/users")

# "Production Employee" is retired (Phase 6, see app/auth.py): it can no longer
# be assigned; existing accounts keep it until an Admin changes or deactivates them.
VALID_ROLES = ["Admin", "Accountant", "Buyer"]
ROLE_ERROR = "Invalid role. Allowed roles: " + ", ".join(VALID_ROLES)
USER_COLUMNS = "id, name, email, role, COALESCE(is_active, 1) AS is_active, created_at, updated_at"


def _get_by_id(conn, user_id: Any):
    rows = execute(conn, f"SELECT {USER_COLUMNS} FROM users WHERE id = ?", [user_id])
    return rows[0] if rows else None


def _find_by_email(conn, email: Any):
    rows = execute(conn, "SELECT id, name, email, password, role, COALESCE(is_active, 1) AS is_active, "
                         "created_at, updated_at FROM users WHERE email = ?", [email])
    return rows[0] if rows else None


def _body(request: Request):
    body = request.state.body
    if body is UNDEFINED or body is None:
        raise TypeError("Cannot destructure the request body")
    return body


def _trim(value: Any) -> str:
    if not isinstance(value, str):
        raise TypeError("value.trim is not a function")
    return js_trim(value)


def _is_zero_or_false(v: Any) -> bool:
    return v is False or (isinstance(v, (int, float)) and not isinstance(v, bool) and v == 0)


@router.get("")
def get_all_users(_: CurrentUser = Depends(require_admin)):
    try:
        with connection() as conn:
            users = execute(conn, f"SELECT {USER_COLUMNS} FROM users ORDER BY id ASC")
        return api_response({"success": True, "users": users})
    except Exception:
        log.exception("Error fetching users")
        return error_response(500, "Unable to fetch user list")


@router.get("/{user_id}")
def get_user_by_id(user_id: str, _: CurrentUser = Depends(require_admin)):
    try:
        with connection() as conn:
            user = _get_by_id(conn, user_id)
        if user is None:
            return error_response(404, "User not found")
        return api_response({"success": True, "user": user})
    except Exception:
        log.exception("Error fetching user")
        return error_response(500, "Unable to fetch user")


@router.post("")
def create_user(request: Request, _: CurrentUser = Depends(require_admin)):
    try:
        body = _body(request)
        name, email, password, role, is_active = (js_get(body, k) for k in ("name", "email", "password", "role", "is_active"))
        if not (js_truthy(name) and js_truthy(email) and js_truthy(password)):
            return error_response(400, "Name, email, and password are required")
        password_error = check_new_password(password)
        if password_error:
            return error_response(400, password_error)
        name_value, name_error = clean_text(name, field="Name", max=LIMITS["name"], required=True)
        if name_error:
            return error_response(400, name_error)
        if not isinstance(email, str) or not is_valid_email(js_trim(email).lower()):
            return error_response(400, "Please provide a valid email address")
        normalized = normalize_role(role if js_truthy(role) else "Buyer")
        if normalized not in VALID_ROLES:
            return error_response(400, ROLE_ERROR)

        with transaction() as conn:
            if _find_by_email(conn, email):
                return error_response(400, "A user with this email already exists")
            active = not _is_zero_or_false(is_active)
            new_id = execute(conn, "INSERT INTO users (name, email, password, role, is_active) VALUES (?, ?, ?, ?, ?)",
                             [name_value, js_trim(email).lower(), hash_password(password), normalized,
                              1 if active else 0])["insertId"]
            created = _get_by_id(conn, new_id)
        return api_response({"success": True, "message": "User created successfully", "user": created}, status_code=201)
    except Exception:
        log.exception("Error creating user")
        return error_response(500, "Server error while creating user")


@router.put("/{user_id}")
def update_user(user_id: str, request: Request, admin: CurrentUser = Depends(require_admin)):
    try:
        target_id = js_number(user_id)
        with transaction() as conn:
            existing = _get_by_id(conn, target_id)
            if existing is None:
                return error_response(404, "User not found")

            body = _body(request)
            name, email, password, role, is_active = (js_get(body, k) for k in ("name", "email", "password", "role", "is_active"))
            new_role = normalize_role(role) if js_truthy(role) else existing["role"]
            active_state = (1 if js_truthy(is_active) else 0) if is_active is not UNDEFINED else existing["is_active"]

            if js_truthy(role) and new_role not in VALID_ROLES:
                return error_response(400, ROLE_ERROR)

            # An admin can't remove their own Admin role or deactivate themselves.
            if admin.id == target_id:
                if new_role != "Admin":
                    return error_response(400, "Cannot revoke your own Admin access. Another administrator must change your role.")
                if active_state == 0:
                    return error_response(400, "Cannot deactivate your own administrator account.")

            if name is not UNDEFINED:
                _, name_error = clean_text(name, field="Name", max=LIMITS["name"], required=True)
                if name_error:
                    return error_response(400, name_error)
            if email is not UNDEFINED and email != "" and (not isinstance(email, str) or not is_valid_email(js_trim(email).lower())):
                return error_response(400, "Please provide a valid email address")

            if js_truthy(email):
                if not isinstance(existing["email"], str):
                    raise TypeError("Cannot read properties of null (reading 'toLowerCase')")
                if email.lower() != existing["email"].lower():
                    in_use = _find_by_email(conn, email)
                    if in_use and in_use["id"] != target_id:
                        return error_response(400, "Email already in use by another user")

            hashed = None
            if js_truthy(password) and _trim(password):
                password_error = check_new_password(password)
                if password_error:
                    return error_response(400, password_error)
                hashed = hash_password(password)

            # Role, status or password changes end the user's existing sessions.
            revoke = bool(hashed) \
                or normalize_role(new_role) != normalize_role(existing["role"]) \
                or js_number(active_state) != js_number(existing["is_active"])
            bump = 1 if revoke else 0

            final_name = _trim(name if js_truthy(name) else existing["name"])
            final_email = _trim(email if js_truthy(email) else existing["email"]).lower()
            active_flag = 1 if js_truthy(active_state) else 0
            if hashed:
                execute(conn, "UPDATE users SET name = ?, email = ?, password = ?, role = ?, is_active = ?, "
                              "token_version = COALESCE(token_version, 0) + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                        [final_name, final_email, hashed, new_role, active_flag, bump, target_id])
            else:
                execute(conn, "UPDATE users SET name = ?, email = ?, role = ?, is_active = ?, "
                              "token_version = COALESCE(token_version, 0) + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                        [final_name, final_email, new_role, active_flag, bump, target_id])
            updated = _get_by_id(conn, target_id)
        return api_response({"success": True, "message": "User updated successfully", "user": updated})
    except Exception:
        log.exception("Error updating user")
        return error_response(500, "Server error while updating user")


@router.patch("/{user_id}/status")
def toggle_user_status(user_id: str, request: Request, admin: CurrentUser = Depends(require_admin)):
    try:
        target_id = js_number(user_id)
        with transaction() as conn:
            existing = _get_by_id(conn, target_id)
            if existing is None:
                return error_response(404, "User not found")
            is_active = js_get(_body(request), "is_active")
            if is_active is not UNDEFINED:
                new_status = 1 if js_truthy(is_active) else 0
            else:
                new_status = 0 if js_truthy(existing["is_active"]) else 1
            if admin.id == target_id and new_status == 0:
                return error_response(400, "Cannot deactivate your own administrator account.")
            # Any status change ends the user's existing sessions.
            execute(conn, "UPDATE users SET is_active = ?, token_version = COALESCE(token_version, 0) + 1, "
                          "updated_at = CURRENT_TIMESTAMP WHERE id = ?", [new_status, target_id])
            updated = _get_by_id(conn, target_id)
        word = "activated" if new_status else "deactivated"
        return api_response({"success": True, "message": f"User account {word} successfully", "user": updated})
    except Exception:
        log.exception("Error updating user status")
        return error_response(500, "Server error while updating user status")


@router.delete("/{user_id}")
def delete_user(user_id: str, admin: CurrentUser = Depends(require_admin)):
    try:
        target_id = js_number(user_id)
        if admin.id == target_id:
            return error_response(400, "Cannot delete your own administrator account.")
        with transaction() as conn:
            if _get_by_id(conn, target_id) is None:
                return error_response(404, "User not found")
            # Phase 3 / H6: users with business history are deactivated, not deleted.
            orders = execute(conn, "SELECT COUNT(*) AS n FROM bookings WHERE user_id = ?", [target_id])[0]["n"]
            verified = execute(conn, "SELECT COUNT(*) AS n FROM bookings WHERE payment_verified_by = ?", [target_id])[0]["n"]
            if js_number(orders) > 0 or js_number(verified) > 0:
                parts = []
                if js_number(orders) > 0:
                    parts.append(f"{js_string(orders)} order{'' if js_number(orders) == 1 else 's'}")
                if js_number(verified) > 0:
                    parts.append(f"{js_string(verified)} verified payment{'' if js_number(verified) == 1 else 's'}")
                return error_response(409, f"This user has {' and '.join(parts)} on record, so they can't be deleted. "
                                           "Deactivate the account instead.")
            execute(conn, "DELETE FROM users WHERE id = ?", [target_id])
        return api_response({"success": True, "message": "User deleted successfully"})
    except Exception as err:
        if sqlstate(err) == "23503":
            return error_response(409, "This user has records that depend on the account, so it can't be deleted. "
                                       "Deactivate the account instead.")
        log.exception("Error deleting user")
        return error_response(500, "Server error while deleting user")
