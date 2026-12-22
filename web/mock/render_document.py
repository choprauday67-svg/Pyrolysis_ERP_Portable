"""Development-only: draws a document with the server's real generators for the
mock API (`npm run dev:mock`), so downloads look exactly like production.

  stdin  JSON {"kind": "invoice" | "gst" | "excel" | "flags" | "payroll-…", ...}
  stdout the file bytes (PDF or .xlsx)

Run with backend_py's virtualenv (mock/api-mock.ts does this). No database is
reachable: DATABASE_URL points at a blocked host and create_engine raises.
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
BACKEND = os.path.normpath(os.path.join(HERE, "..", "..", "backend_py"))

os.environ["DATABASE_URL"] = "postgresql://blocked:blocked@blocked.invalid:1/blocked"
for k in [k for k in os.environ if k.startswith("PG") or k == "POSTGRES_URL" or k.startswith("ZOHO_")]:
    del os.environ[k]
os.environ.setdefault("JWT_SECRET", "x" * 48 + "-mock-renderer-only")
os.environ["DISABLE_STARTUP_TASKS"] = "true"

import sqlalchemy  # noqa: E402


def _blocked(*_a, **_k):
    raise RuntimeError("mock renderer: database access is blocked")


sqlalchemy.create_engine = _blocked
sys.path.insert(0, BACKEND)


def main() -> None:
    req = json.load(sys.stdin)
    kind = req["kind"]
    if kind == "invoice":
        from app.pdf.invoice import generate_invoice_pdf
        body = generate_invoice_pdf(req["invoice"], req["items"], req.get("settings") or [])
    elif kind == "gst":
        from app.pdf.gst_report import gst_sales_pdf
        body = gst_sales_pdf(req["rows"], req.get("company") or {}, req["from"], req["to"], req.get("items") or [])
    elif kind == "excel":
        from app.reports_export import monthly_profit_workbook
        body = monthly_profit_workbook(req["month"], req["fin"], req.get("detail"))
    elif kind == "flags":  # JSON, for the Action needed strip
        from app.reports_export import missing_direct_costs
        from app.review_flags import HIGH_VALUE, review_flags
        body = json.dumps({"high_value_threshold": HIGH_VALUE, "missing_costs": missing_direct_costs(req["expenses"]),
                           "review_flags": review_flags(req["rows"], req["items"], req.get("company") or {})}).encode()
    elif kind in ("payroll-pdf", "payroll-excel"):
        from app.payroll_export import payroll_pdf, payroll_workbook
        render = payroll_pdf if kind == "payroll-pdf" else payroll_workbook
        body = render(req["month"], req["sheet"], req["totals"])
    else:
        raise SystemExit(f"unknown kind {kind}")
    sys.stdout.buffer.write(body)


if __name__ == "__main__":
    main()
