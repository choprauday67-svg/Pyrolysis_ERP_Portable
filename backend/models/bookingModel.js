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
            notes = null,
            billing_name = null,
            billing_gstin = null,
            billing_address = null,
            billing_state = null,
            billing_state_code = null
        } = data;

        const [result] = await db.execute(
            `INSERT INTO bookings (
                user_id, product_type, quantity, unit_price, taxable_amount, tax_amount, grand_total,
                payment_status, payment_method, payment_reference, payment_amount,
                status, delivery_address, notes,
                billing_name, billing_gstin, billing_address, billing_state, billing_state_code
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
                notes,
                billing_name,
                billing_gstin,
                billing_address,
                billing_state,
                billing_state_code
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

    // Only links while the order is paid, awaiting acceptance and not yet invoiced.
    linkInvoice: async (id, { invoice_id, invoice_number }) => {
        const [result] = await db.execute(`
            UPDATE bookings 
            SET invoice_id = ?,
                invoice_number = ?,
                status = 'Accepted',
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND invoice_id IS NULL AND payment_status = 'Paid'
              AND status IN ('Pending Approval', 'Pending Payment')
        `, [invoice_id, invoice_number, id]);
        return result.affectedRows;
    },

    /**
     * Compare-and-set status change (Phase 3 / C5). Applies `set` only while the
     * order still has the status and payment status the caller checked, so two
     * people acting on the same order cannot both succeed. Returns affectedRows
     * (0 = the order changed in the meantime). A value of Booking.NOW writes
     * CURRENT_TIMESTAMP.
     */
    transition: async (id, expected, set) => {
        const allowed = ['status', 'payment_status', 'payment_method', 'payment_reference', 'payment_amount',
            'payment_date', 'payment_verified_at', 'payment_verified_by', 'rejection_reason', 'refund_due'];
        const parts = [];
        const values = [];
        for (const [col, val] of Object.entries(set)) {
            if (!allowed.includes(col)) throw new Error(`transition: column ${col} not allowed`);
            if (val === Booking.NOW) {
                parts.push(`${col} = CURRENT_TIMESTAMP`);
            } else {
                parts.push(`${col} = ?`);
                values.push(val);
            }
        }
        values.push(id, expected.status, expected.payment_status);
        const [result] = await db.execute(
            `UPDATE bookings SET ${parts.join(', ')}, updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND status = ? AND payment_status = ?`,
            values
        );
        return result.affectedRows;
    },

    logEvent: async ({ booking_id, action, from_status, to_status, from_payment_status, to_payment_status, actor_id, note }) => {
        await db.execute(
            `INSERT INTO booking_events
                (booking_id, action, from_status, to_status, from_payment_status, to_payment_status, actor_id, note)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [booking_id, action, from_status || null, to_status || null, from_payment_status || null,
                to_payment_status || null, actor_id || null, note || null]
        );
    },

    getEvents: async (bookingId) => {
        const [rows] = await db.execute(
            `SELECT e.*, u.name AS actor_name FROM booking_events e
             LEFT JOIN users u ON u.id = e.actor_id
             WHERE e.booking_id = ? ORDER BY e.created_at ASC, e.id ASC`,
            [bookingId]
        );
        return rows;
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
              AND status IN ('Accepted', 'Processing') AND payment_status = 'Paid' AND invoice_id IS NOT NULL
        `, [reason || null, id]);
        return result.affectedRows;
    },

    getByInvoiceId: async (invoiceId) => {
        const [rows] = await db.execute('SELECT * FROM bookings WHERE invoice_id = ?', [invoiceId]);
        return rows[0];
    }
};

Booking.NOW = Symbol('CURRENT_TIMESTAMP');

module.exports = Booking;

