# Fonts used by the PDF generators (app/pdf)

| File | Used by | Source | Licence |
|------|---------|--------|---------|
| `Roboto-Regular.ttf`, `Roboto-Medium.ttf`, `Roboto-Italic.ttf`, `Roboto-MediumItalic.ttf` | invoice PDFs (`app/pdf/engine.py`, `invoice.py`) and the GST sales report (`gst_report.py`) | the Roboto files bundled with pdfmake 0.3.11 (`build/vfs_fonts.js`), which the Express backend embedded | Apache License 2.0 — Roboto © Google; <https://www.apache.org/licenses/LICENSE-2.0> |
| `Helvetica.afm`, `Helvetica-Bold.afm` | Nothing since 2026-12-18 (the GST sales report, `app/pdf/gst_report.py`, now uses Roboto); kept unchanged. Earlier: GST sales report PDF — metrics only; the fonts themselves are the PDF standard fonts and are not embedded | the Adobe Core 14 AFM files bundled with pdfkit 0.18 (`js/data/*.afm`) | Adobe Core 14 AFM terms: free to use, copy and distribute with Adobe's copyright notices kept (they are, in each file's header). pdfkit ships these files without Adobe's separate licence note — confirm in the final audit |

The files are byte-for-byte the copies the Node backend used, so the PDFs
lay out exactly as before. Do not edit or re-subset them.
