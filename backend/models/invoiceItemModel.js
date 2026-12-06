const db = require('../config/db');

const InvoiceItem = {
  getByInvoiceId: async (invoiceId) => {
    const [rows] = await db.execute('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC', [invoiceId]);
    return rows;
  }
};

module.exports = InvoiceItem;
