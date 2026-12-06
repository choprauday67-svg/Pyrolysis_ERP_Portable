const db = require('../config/db');

// Phase 5 steps 5–6: invoice writes moved to FastAPI. Kept for the PDFs
// (getById) and reports (getSalesGstSummary).
const Invoice = {
  getById: async (id) => {
    const [rows] = await db.execute('SELECT * FROM invoices WHERE id = ?', [id]);
    return rows[0];
  },

  getSalesGstSummary: async (fromDate, toDate) => {
    // Drafts are not issued invoices; cancelled ones stay listed with their status.
    const conditions = ["payment_status <> 'Draft'"];
    const params = [];

    if (fromDate) {
      conditions.push("date(invoice_date) >= date(?)");
      params.push(fromDate);
    }
    if (toDate) {
      conditions.push("date(invoice_date) <= date(?)");
      params.push(toDate);
    }

    const where = `WHERE ${conditions.join(' AND ')}`;
    const [rows] = await db.execute(`
      SELECT invoice_number, invoice_date, customer_name, gst_number, taxable_amount, cgst, sgst, igst, total_amount, payment_status
      FROM invoices
      ${where}
      ORDER BY invoice_date DESC, invoice_number DESC
    `, params);
    return rows;
  }
};

module.exports = Invoice;
