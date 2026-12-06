'use strict';

const db = require('../config/db');

// Phase 5 step 6: order writes and lists moved to FastAPI. Kept for the PDFs:
// getById (order invoice PDF) and getByInvoiceId (invoice PDF).
const Booking = {
    getById: async (id) => {
        const [rows] = await db.execute(`
            SELECT 
                b.*,
                COALESCE(b.order_ref, '#BK-' || substr('0000' || b.id, -4, 4)) AS order_ref,
                u.name AS customer_name,
                u.email AS customer_email,
                u.email AS buyer_email,
                i.invoice_number AS generated_invoice_number,
                i.payment_status AS invoice_payment_status
            FROM bookings b
            LEFT JOIN users u ON b.user_id = u.id
            LEFT JOIN invoices i ON b.invoice_id = i.id
            WHERE b.id = ?
        `, [id]);
        return rows[0] || null;
    },

    getByInvoiceId: async (invoiceId) => {
        const [rows] = await db.execute('SELECT * FROM bookings WHERE invoice_id = ?', [invoiceId]);
        return rows[0];
    }
};

module.exports = Booking;

