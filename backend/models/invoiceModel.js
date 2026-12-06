const db = require('../config/db');

const Invoice = {
  getAll: async () => {
    const [rows] = await db.execute('SELECT * FROM invoices ORDER BY invoice_date DESC, id DESC');
    return rows;
  },

  getById: async (id) => {
    const [rows] = await db.execute('SELECT * FROM invoices WHERE id = ?', [id]);
    return rows[0];
  },

  getByNumber: async (invoiceNumber) => {
    const [rows] = await db.execute('SELECT * FROM invoices WHERE invoice_number = ?', [invoiceNumber]);
    return rows[0];
  },

  create: async (data) => {
    const {
      invoice_number,
      customer_id,
      customer_name,
      gst_number,
      address,
      phone,
      invoice_date,
      taxable_amount,
      cgst,
      sgst,
      igst,
      total_amount,
      payment_status,
      booking_id = null,
      order_ref = null,
      place_of_supply = null
    } = data;

    const [result] = await db.execute(
      `INSERT INTO invoices
        (invoice_number, customer_id, customer_name, gst_number, address, phone, invoice_date, taxable_amount, cgst, sgst, igst, total_amount, payment_status, booking_id, order_ref, place_of_supply)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        invoice_number,
        customer_id || null,
        customer_name,
        gst_number,
        address,
        phone,
        invoice_date,
        taxable_amount,
        cgst,
        sgst,
        igst,
        total_amount,
        payment_status,
        booking_id,
        order_ref,
        place_of_supply
      ]
    );
    return result.insertId;
  },

  // Phase 3 / H5: an issued invoice is cancelled, never deleted; its number stays used.
  cancel: async (id, reason) => {
    const [result] = await db.execute(
      `UPDATE invoices SET payment_status = 'Cancelled', cancelled_at = CURRENT_TIMESTAMP, cancel_reason = ?,
              updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND payment_status <> 'Cancelled'`,
      [reason, id]
    );
    return result.affectedRows;
  },

  update: async (id, data) => {
    const fields = [];
    const values = [];

    const keys = [
      'customer_id',
      'customer_name',
      'gst_number',
      'address',
      'phone',
      'invoice_date',
      'taxable_amount',
      'cgst',
      'sgst',
      'igst',
      'total_amount',
      'payment_status',
      'place_of_supply'
    ];

    keys.forEach((key) => {
      if (data[key] !== undefined) {
        fields.push(`${key} = ?`);
        values.push(data[key]);
      }
    });

    if (fields.length === 0) {
      return 0;
    }

    values.push(id);
    const [result] = await db.execute(`UPDATE invoices SET ${fields.join(', ')} WHERE id = ?`, values);
    return result.affectedRows;
  },

  delete: async (id) => {
    const [result] = await db.execute('DELETE FROM invoices WHERE id = ?', [id]);
    return result.affectedRows;
  },

  getLastInvoiceNumber: async () => {
    const [rows] = await db.execute('SELECT invoice_number FROM invoices ORDER BY id DESC LIMIT 1');
    return rows[0] && rows[0].invoice_number ? rows[0].invoice_number : null;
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
