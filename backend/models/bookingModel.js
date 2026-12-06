'use strict';

const db = require('../config/db');

const Booking = {
    // Insert + order_ref update run in one transaction, so a booking never
    // exists without its order reference.
    create: async (data) => db.withTransaction(async () => {
        const {
            user_id,
            product_type,
            quantity,
            unit_price = 0,
            taxable_amount = 0,
            tax_amount = 0,
            grand_total = 0,
            payment_status = 'Pending',
            payment_method = 'Bank Transfer / NEFT',
            payment_reference = null,
            payment_amount = 0,
            status = 'Pending Payment',
            delivery_address = null,
            notes = null
        } = data;

        const [result] = await db.execute(
            `INSERT INTO bookings (
                user_id, product_type, quantity, unit_price, taxable_amount, tax_amount, grand_total,
                payment_status, payment_method, payment_reference, payment_amount,
                status, delivery_address, notes
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                user_id,
                product_type,
                quantity,
                unit_price,
                taxable_amount,
                tax_amount,
                grand_total,
                payment_status,
                payment_method,
                payment_reference,
                payment_amount || grand_total,
                status,
                delivery_address,
                notes
            ]
        );

        const insertId = result.insertId;
        const orderRef = `#BK-${String(insertId).padStart(4, '0')}`;
        await db.execute('UPDATE bookings SET order_ref = ? WHERE id = ?', [orderRef, insertId]);

        return insertId;
    }),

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

    getByUser: async (user_id) => {
        const [rows] = await db.execute(`
            SELECT 
                b.*,
                COALESCE(b.order_ref, '#BK-' || substr('0000' || b.id, -4, 4)) AS order_ref,
                u.name AS customer_name,
                u.email AS customer_email,
                u.email AS buyer_email,
                i.invoice_number AS generated_invoice_number,
                i.id AS linked_invoice_id
            FROM bookings b
            LEFT JOIN users u ON b.user_id = u.id
            LEFT JOIN invoices i ON b.invoice_id = i.id
            WHERE b.user_id = ?
            ORDER BY b.created_at DESC, b.id DESC
        `, [user_id]);
        return rows;
    },

    getAll: async () => {
        const [rows] = await db.execute(`
            SELECT 
                b.*,
                COALESCE(b.order_ref, '#BK-' || substr('0000' || b.id, -4, 4)) AS order_ref,
                u.name AS customer_name,
                u.email AS customer_email,
                u.email AS buyer_email,
                i.invoice_number AS generated_invoice_number,
                i.id AS linked_invoice_id,
                v.name AS verifier_name
            FROM bookings b
            LEFT JOIN users u ON b.user_id = u.id
            LEFT JOIN invoices i ON b.invoice_id = i.id
            LEFT JOIN users v ON b.payment_verified_by = v.id
            ORDER BY b.created_at DESC, b.id DESC
        `);
        return rows;
    },

    submitPayment: async (id, { payment_method, payment_reference, payment_amount }) => {
        const [result] = await db.execute(`
            UPDATE bookings 
            SET payment_method = ?,
                payment_reference = ?,
                payment_amount = ?,
                payment_status = 'Pending Verification',
                status = CASE WHEN status = 'Pending Payment' THEN 'Pending Approval' ELSE status END,
                payment_date = CURRENT_TIMESTAMP,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
        `, [payment_method, payment_reference, payment_amount, id]);
        return result.affectedRows;
    },

    verifyPayment: async (id, { verified_by, payment_amount }) => {
        const [result] = await db.execute(`
            UPDATE bookings 
            SET payment_status = 'Paid',
                payment_verified_at = CURRENT_TIMESTAMP,
                payment_verified_by = ?,
                payment_amount = COALESCE(?, payment_amount, grand_total),
                status = CASE WHEN status = 'Pending Payment' THEN 'Pending Approval' ELSE status END,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
        `, [verified_by, payment_amount, id]);
        return result.affectedRows;
    },

    linkInvoice: async (id, { invoice_id, invoice_number }) => {
        const [result] = await db.execute(`
            UPDATE bookings 
            SET invoice_id = ?,
                invoice_number = ?,
                status = 'Accepted',
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND invoice_id IS NULL
        `, [invoice_id, invoice_number, id]);
        return result.affectedRows;
    },

    updateStatus: async (id, status, rejection_reason = null) => {
        const [result] = await db.execute(`
            UPDATE bookings 
            SET status = ?,
                rejection_reason = COALESCE(?, rejection_reason),
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
        `, [status, rejection_reason, id]);
        return result.affectedRows;
    },

    markShipped: async (id, { reason } = {}) => {
        const [result] = await db.execute(`
            UPDATE bookings 
            SET status = 'Shipped',
                stock_deducted = 1,
                shipped_at = CURRENT_TIMESTAMP,
                rejection_reason = COALESCE(?, rejection_reason),
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND COALESCE(stock_deducted, 0) = 0
        `, [reason || null, id]);
        return result.affectedRows;
    },

    getByInvoiceId: async (invoiceId) => {
        const [rows] = await db.execute('SELECT * FROM bookings WHERE invoice_id = ?', [invoiceId]);
        return rows[0];
    }
};

module.exports = Booking;

