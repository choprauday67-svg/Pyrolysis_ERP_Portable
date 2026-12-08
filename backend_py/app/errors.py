"""Errors that become Express-style `{success:false, message}` responses."""

from __future__ import annotations

import html


class ApiError(Exception):
    def __init__(self, status_code: int, message: str):
        super().__init__(message)
        self.status_code = status_code
        self.message = message


def express_not_found_html(method: str, path: str) -> bytes:
    """The page Express (finalhandler) sends for a route that doesn't exist."""
    return (
        '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n'
        "<title>Error</title>\n</head>\n<body>\n"
        f"<pre>Cannot {html.escape(method)} {html.escape(path)}</pre>\n"
        "</body>\n</html>\n"
    ).encode("utf-8")
