# Fonts used by the PDF generators (app/pdf)

| File | Used by | Source | Licence |
|------|---------|--------|---------|
| `Roboto-Regular.ttf`, `Roboto-Medium.ttf`, `Roboto-Italic.ttf`, `Roboto-MediumItalic.ttf` | invoice PDFs (`app/pdf/engine.py`, `invoice.py`) and the GST sales report (`gst_report.py`) | the Roboto files bundled with pdfmake 0.3.11 (`build/vfs_fonts.js`), which the Express backend embedded | Apache License 2.0 — Roboto © Google; <https://www.apache.org/licenses/LICENSE-2.0> |

The files are byte-for-byte the copies the Node backend used, so the PDFs
lay out exactly as before. Do not edit or re-subset them.
