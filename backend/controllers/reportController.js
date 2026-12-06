// Phase 5, step 7: every report endpoint moved to FastAPI
// (backend_py/app/routers/reports.py) except this PDF export, which stays with
// the other PDFs (pdfkit/pdfmake) until they migrate. The proxy and vercel.json
// route only GET /api/reports/gst-sales/export/pdf here.
const PDFDocument = require('pdfkit');
const Invoice = require('../models/invoiceModel');
const Settings = require('../models/settingsModel');
const { todayLocal, isValidDate } = require('../utils/dateRange');

const formatCurrency = (value) => `₹ ${Number(value || 0).toFixed(2)}`;

// Returns 'YYYY-MM-DD', or null when the value is missing or not a date
// (same rule as parse_date_input in backend_py/app/dates.py).
const parseDateInput = (value) => {
  if (!value) return null;
  if (isValidDate(value)) return value;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
};

exports.exportGstSalesPdf = async (req, res) => {
  try {
    const from = parseDateInput(req.query.from) || '1970-01-01';
    const to = parseDateInput(req.query.to) || todayLocal();
    const report = await Invoice.getSalesGstSummary(from, to);
    const company = {};
    (await Settings.getAll()).forEach((r) => { company[r.setting_key] = r.setting_value; });
    const doc = new PDFDocument({ size: 'A4', margin: 40 });

    // ── Company Branding Header ──────────────────────────────────────────
    doc.fontSize(20).font('Helvetica-Bold').fillColor('#2c3e50').text(String(company.COMPANY_NAME || 'Harit Mangal Industries').toUpperCase(), { align: 'left' });
    doc.fontSize(9).font('Helvetica').fillColor('#7f8c8d').text('Sustainable Energy & Pyrolysis Solutions', { align: 'left' });
    doc.moveDown(0.5);

    const addressX = doc.x;
    const addressY = doc.y;
    doc.fontSize(8).fillColor('#34495e');
    // Company details come from settings (this header used to hard-code a Delhi address and GSTIN).
    doc.text(company.COMPANY_ADDRESS || 'Antri, Gwalior, Madhya Pradesh - 474006, India', addressX, addressY, { width: 300 });
    doc.text(`GSTIN: ${company.COMPANY_GST || '23AAACH7400M1ZZ'}`);
    
    // Report Title
    doc.fontSize(16).font('Helvetica-Bold').fillColor('#2c3e50').text('GST SALES REPORT', 40, addressY, { align: 'right' });
    doc.fontSize(10).font('Helvetica').fillColor('#7f8c8d').text(`Range: ${from} to ${to}`, 40, doc.y, { align: 'right' });
    doc.moveDown(2);

    const headers = ['Invoice', 'Date', 'Customer', 'GSTIN', 'Taxable', 'CGST', 'SGST', 'IGST', 'Total', 'Status'];
    const columnWidths = [50, 45, 85, 85, 45, 35, 35, 35, 50, 45];
    
    // Table Header Background
    const tableTop = doc.y;
    doc.rect(40, tableTop - 5, 515, 20).fill('#ecf0f1');

    let x = 40;
    doc.fontSize(9).font('Helvetica-Bold').fillColor('#2c3e50');
    headers.forEach((header, idx) => {
      doc.text(header, x, tableTop, { width: columnWidths[idx] });
      x += columnWidths[idx];
    });
    doc.moveDown(1);
    doc.font('Helvetica').fillColor('#000');

    report.forEach((row) => {
      let rowX = 40;
      const rowY = doc.y;
      doc.text(row.invoice_number, rowX, rowY, { width: columnWidths[0] }); rowX += columnWidths[0];
      doc.text(row.invoice_date, rowX, rowY, { width: columnWidths[1] }); rowX += columnWidths[1];
      doc.text(row.customer_name, rowX, rowY, { width: columnWidths[2] }); rowX += columnWidths[2];
      doc.text(row.gst_number, rowX, rowY, { width: columnWidths[3] }); rowX += columnWidths[3];
      doc.text(formatCurrency(row.taxable_amount), rowX, rowY, { width: columnWidths[4] }); rowX += columnWidths[4];
      doc.text(formatCurrency(row.cgst), rowX, rowY, { width: columnWidths[5] }); rowX += columnWidths[5];
      doc.text(formatCurrency(row.sgst), rowX, rowY, { width: columnWidths[6] }); rowX += columnWidths[6];
      doc.text(formatCurrency(row.igst), rowX, rowY, { width: columnWidths[7] }); rowX += columnWidths[7];
      doc.text(formatCurrency(row.total_amount), rowX, rowY, { width: columnWidths[8] }); rowX += columnWidths[8];
      doc.text(row.payment_status, rowX, rowY, { width: columnWidths[9] });
      
      // Handle pagination if row is too low
      if (doc.y > 750) { doc.addPage(); doc.y = 40; } else { doc.moveDown(0.5); }
    });

    doc.moveDown(2);
    doc.fontSize(9).font('Helvetica').fillColor('#7f8c8d').text('This is a computer-generated report and does not require a physical signature.', 40, doc.y, { align: 'center' });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="gst_sales_${from}_to_${to}.pdf"`);
    doc.pipe(res);
    doc.end();
  } catch (err) {
    console.error('Export GST sales PDF error:', err);
    res.status(500).json({ success: false, message: 'Unable to export GST sales report PDF' });
  }
};
