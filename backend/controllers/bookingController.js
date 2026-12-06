'use strict';

const Booking = require('../models/bookingModel');
const { cleanText, isValidPaymentReference, LIMITS } = require('../utils/validation');
const Rates = require('../models/ratesModel');
const Invoice = require('../models/invoiceModel');
const InvoiceItem = require('../models/invoiceItemModel');
const Sales = require('../models/salesModel');
const Settings = require('../models/settingsModel');
const db = require('../config/db');
const { todayLocal } = require('../utils/dateRange');
const inventoryService = require('../services/inventoryService');
const { generateInvoicePdf } = require('../services/invoicePdfService');
const { nextInvoiceNumber } = require('../services/invoiceNumbering');
const gst = require('../utils/gst');

const safeNumber = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
// Money is rounded and taxed in whole paise (utils/money.js), not with float maths.
const { round2, gstBreakdown } = require('../utils/money');
const GST_RATE_PERCENT = 18;

const HSN = { 'Oil': '3811', 'Pyrolysis Oil': '3811', 'Carbon Black': '2803', 'Steel': '7204', 'Steel Wire': '7204' };
const UNITS = { 'Oil': 'Litre', 'Pyrolysis Oil': 'Litre', 'Carbon Black': 'kg', 'Steel': 'kg', 'Steel Wire': 'kg' };

// ── Order rules (Phase 3 / C5) ───────────────────────────────────────────────
// Every status change is checked here and applied with a compare-and-set update
// (Booking.transition), inside a transaction that also writes booking_events.
//
//   Pending Payment  --buyer submits payment-->  Pending Approval (payment: Pending Verification)
//   Pending Approval --verify payment-->         payment: Paid
//   Pending Approval --reject payment-->         Pending Payment (payment: Failed; buyer can resubmit)
//   Pending Approval + Paid --accept-->          Accepted, GST invoice issued
//   Accepted         --process-->                Processing
//   Accepted/Processing --ship (paid, invoiced, in stock)--> Shipped (stock deducted once)
//   Shipped          --complete-->               Completed
//   before Shipped   --reject / cancel-->        Rejected / Cancelled; a Paid order is flagged
//                                                refund_due and its invoice is cancelled
// Anything else answers 409 with the reason.
const BEFORE_SHIPPING = ['Pending Payment', 'Pending Approval', 'Accepted', 'Processing'];
const FINISHED = ['Completed', 'Rejected', 'Cancelled'];

class OrderConflict extends Error {
    constructor(message) { super(message); this.code = 'ORDER_CONFLICT'; }
}
const STALE_MESSAGE = 'This order was changed by someone else just now. Refresh and try again.';

const conflict = (res, message, booking) => res.status(409).json({
    success: false,
    message,
    status: booking ? booking.status : undefined,
    payment_status: booking ? booking.payment_status : undefined
});

// Applies a guarded change and records it. Throws OrderConflict if the order no
// longer has the status/payment status it was checked with.
async function applyTransition(booking, set, { action, actorId, note }) {
    const changed = await Booking.transition(
        booking.id,
        { status: booking.status, payment_status: booking.payment_status },
        set
    );
    if (changed !== 1) throw new OrderConflict(STALE_MESSAGE);
    await Booking.logEvent({
        booking_id: booking.id,
        action,
        from_status: booking.status,
        to_status: set.status || booking.status,
        from_payment_status: booking.payment_status,
        to_payment_status: set.payment_status || booking.payment_status,
        actor_id: actorId,
        note
    });
}

// Ends an order before shipping (reject or cancel). Paid orders are flagged for
// refund and their invoice is cancelled, so no live invoice remains for goods
// that will never ship.
async function closeBeforeShipping(booking, newStatus, reason, actorId) {
    await db.withTransaction(async () => {
        const isPaid = booking.payment_status === 'Paid';
        await applyTransition(booking, {
            status: newStatus,
            rejection_reason: reason,
            refund_due: isPaid ? 1 : 0
        }, { action: newStatus === 'Rejected' ? 'reject' : 'cancel', actorId, note: reason });
        if (booking.invoice_id) {
            await Invoice.cancel(booking.invoice_id, `Order ${booking.order_ref || booking.id} ${newStatus.toLowerCase()}: ${reason}`);
        }
    });
}

async function getCompanyStateCode() {
    const rows = await Settings.getAll();
    const map = {};
    rows.forEach((r) => { map[r.setting_key] = r.setting_value; });
    return gst.companyStateCode(map);
}

// Validates the optional buyer billing details (Phase 3 / H5).
// Returns { error } or { value: { billing_* fields } }.
function readBillingDetails(body, companyCode) {
    const nameCheck = cleanText(body.billing_name, { field: 'Billing name', max: LIMITS.name });
    if (nameCheck.error) return { error: nameCheck.error };
    const addressCheck = cleanText(body.billing_address, { field: 'Billing address', max: LIMITS.address });
    if (addressCheck.error) return { error: addressCheck.error };

    const gstin = gst.normalizeGstin(body.billing_gstin);
    if (gstin && !gst.isValidGstin(gstin)) {
        return { error: 'GSTIN must be 15 characters, e.g. 23ABCDE1234F1Z5' };
    }

    let stateCode = null;
    if (body.billing_state_code !== undefined && body.billing_state_code !== null && body.billing_state_code !== '') {
        stateCode = gst.resolveStateCode(body.billing_state_code);
        if (!stateCode) return { error: 'Unknown billing state code' };
    } else if (body.billing_state) {
        stateCode = gst.resolveStateCode(body.billing_state);
        if (!stateCode) return { error: 'Unknown billing state' };
    }
    if (gstin) {
        const fromGstin = gstin.slice(0, 2);
        if (stateCode && stateCode !== fromGstin) {
            return { error: `GSTIN ${gstin} belongs to ${gst.stateName(fromGstin)}, not ${gst.stateName(stateCode)}` };
        }
        stateCode = fromGstin;
    }

    return {
        value: {
            billing_name: nameCheck.value || null,
            billing_gstin: gstin || null,
            billing_address: addressCheck.value || null,
            billing_state: stateCode ? gst.stateName(stateCode) : null,
            billing_state_code: stateCode || null
        },
        interstate: Boolean(stateCode && stateCode !== companyCode)
    };
}

// 1. Create Purchase Booking (Buyer)
exports.createBooking = async (req, res) => {
    try {
        const { product_type, quantity, payment_method, payment_reference, delivery_address, notes } = req.body;
        const numQty = parseFloat(quantity);
        if (!numQty || numQty <= 0 || !Number.isFinite(numQty)) {
            return res.status(400).json({ success: false, message: "Invalid quantity for booking" });
        }

        const addressCheck = cleanText(delivery_address, { field: 'Delivery address', max: LIMITS.address });
        const notesCheck = cleanText(notes, { field: 'Notes', max: LIMITS.notes });
        const methodCheck = cleanText(payment_method, { field: 'Payment method', max: LIMITS.paymentMethod });
        const textError = addressCheck.error || notesCheck.error || methodCheck.error;
        if (textError) {
            return res.status(400).json({ success: false, message: textError });
        }
        if (payment_reference && typeof payment_reference === 'string' && payment_reference.trim()
            && !isValidPaymentReference(payment_reference)) {
            return res.status(400).json({ success: false, message: "Transaction / UTR reference must be 6-40 letters, digits, '_', '-' or '/'" });
        }

        const companyCode = await getCompanyStateCode();
        const billing = readBillingDetails(req.body, companyCode);
        if (billing.error) {
            return res.status(400).json({ success: false, message: billing.error });
        }

        const unitRate = await Rates.getRate(product_type);
        if (!unitRate) {
            return res.status(400).json({ success: false, message: "Invalid commodity type for booking" });
        }

        // Authoritative Backend Calculation: 18% GST, as IGST for a buyer in
        // another state, otherwise 9% CGST + 9% SGST (each rounded to the paisa).
        // Acceptance invoices with the same split, so invoice total = amount paid.
        const rate = parseFloat(unitRate);
        const tax = gstBreakdown(rate * numQty, GST_RATE_PERCENT, { interstate: billing.interstate });
        const taxableAmount = tax.taxable;
        const taxAmount = tax.tax;
        const grandTotal = tax.total;

        // Initial state
        let paymentStatus = 'Pending';
        let orderStatus = 'Pending Payment';
        const cleanRef = payment_reference && typeof payment_reference === 'string' ? payment_reference.trim() : null;
        if (cleanRef) {
            paymentStatus = 'Pending Verification';
            orderStatus = 'Pending Approval';
        }

        const bookingId = await db.withTransaction(async () => {
            const id = await Booking.create({
                user_id: req.user.id,
                product_type,
                quantity: numQty,
                unit_price: rate,
                taxable_amount: taxableAmount,
                tax_amount: taxAmount,
                grand_total: grandTotal,
                payment_status: paymentStatus,
                payment_method: payment_method || 'Bank Transfer / NEFT',
                payment_reference: cleanRef,
                payment_amount: grandTotal,
                status: orderStatus,
                delivery_address: delivery_address || null,
                notes: notes || null,
                ...billing.value
            });
            await Booking.logEvent({
                booking_id: id, action: 'create', to_status: orderStatus,
                to_payment_status: paymentStatus, actor_id: req.user.id
            });
            return id;
        });

        const createdBooking = await Booking.getById(bookingId);

        res.status(201).json({
            success: true,
            message: "Purchase booking submitted successfully",
            bookingId,
            booking: createdBooking,
            orderRef: createdBooking ? createdBooking.order_ref : `#BK-${String(bookingId).padStart(4, '0')}`,
            taxableAmount,
            taxAmount,
            grandTotal
        });
    } catch (err) {
        console.error("Booking error:", err);
        res.status(500).json({ success: false, message: "System error during booking execution" });
    }
};

// 2. Get Buyer's Own Bookings (Buyer)
exports.getCustomerBookings = async (req, res) => {
    try {
        const bookings = await Booking.getByUser(req.user.id);
        res.json({ success: true, data: bookings });
    } catch (err) {
        console.error("Fetch buyer bookings error:", err);
        res.status(500).json({ success: false, message: "Internal Error" });
    }
};

// 3. Get All Bookings (Admin & Accountant)
exports.getAllBookings = async (req, res) => {
    try {
        const bookings = await Booking.getAll();
        res.json({ success: true, data: bookings });
    } catch (err) {
        console.error("Fetch all bookings error:", err);
        res.status(500).json({ success: false, message: "Internal Error" });
    }
};

// 4. Get Single Booking (Buyer own or Admin)
exports.getBookingById = async (req, res) => {
    try {
        const booking = await Booking.getById(req.params.id);
        if (!booking) {
            return res.status(404).json({ success: false, message: "Booking not found" });
        }

        // Access check: Admin or the buyer who owns the booking
        if (req.user.role !== 'Admin' && req.user.role !== 'Accountant' && booking.user_id !== req.user.id) {
            return res.status(403).json({ success: false, message: "Not authorized to view this booking" });
        }

        res.json({ success: true, data: booking });
    } catch (err) {
        console.error("Fetch booking by id error:", err);
        res.status(500).json({ success: false, message: "Internal Error" });
    }
};

// 4b. Order history (Admin & Accountant)
exports.getBookingEvents = async (req, res) => {
    try {
        const booking = await Booking.getById(req.params.id);
        if (!booking) {
            return res.status(404).json({ success: false, message: "Booking not found" });
        }
        const events = await Booking.getEvents(booking.id);
        res.json({ success: true, data: events });
    } catch (err) {
        console.error("Fetch booking events error:", err);
        res.status(500).json({ success: false, message: "Internal Error" });
    }
};

// Wraps an action so OrderConflict becomes a 409 and everything else a 500.
const handle = (label, fallbackMessage, fn) => async (req, res) => {
    try {
        await fn(req, res);
    } catch (err) {
        if (err && err.code === 'ORDER_CONFLICT') {
            const current = await Booking.getById(req.params.id).catch(() => null);
            return conflict(res, err.message, current);
        }
        console.error(`${label} error:`, err);
        res.status(500).json({ success: false, message: fallbackMessage });
    }
};

// 5. Submit Payment Details (Buyer)
exports.submitPayment = handle('Submit payment', 'Failed to submit payment details', async (req, res) => {
    const bookingId = req.params.id;
    const booking = await Booking.getById(bookingId);
    if (!booking) {
        return res.status(404).json({ success: false, message: "Booking not found" });
    }

    if (booking.user_id !== req.user.id && req.user.role !== 'Admin') {
        return res.status(403).json({ success: false, message: "Not authorized to update this booking" });
    }

    const { payment_method, payment_reference } = req.body;
    if (!payment_reference || typeof payment_reference !== 'string' || !payment_reference.trim()) {
        return res.status(400).json({ success: false, message: "Transaction / UTR reference number is required" });
    }
    if (!isValidPaymentReference(payment_reference)) {
        return res.status(400).json({ success: false, message: "Transaction / UTR reference must be 6-40 letters, digits, '_', '-' or '/'" });
    }
    const methodCheck = cleanText(payment_method, { field: 'Payment method', max: LIMITS.paymentMethod });
    if (methodCheck.error) {
        return res.status(400).json({ success: false, message: methodCheck.error });
    }

    // Payment can be (re)submitted only before it is verified, and only while
    // the order is still waiting for payment or approval.
    if (!['Pending', 'Failed'].includes(booking.payment_status)
        || !['Pending Payment', 'Pending Approval'].includes(booking.status)) {
        const message = booking.payment_status === 'Pending Verification'
            ? 'Payment details were already submitted and are awaiting verification.'
            : booking.payment_status === 'Paid'
                ? 'Payment for this order is already verified.'
                : `Payment cannot be submitted for an order that is ${booking.status}.`;
        return conflict(res, message, booking);
    }

    await db.withTransaction(async () => {
        await applyTransition(booking, {
            payment_method: payment_method || booking.payment_method || 'Bank Transfer / NEFT',
            payment_reference: payment_reference.trim(),
            payment_amount: booking.grand_total,  // authoritative amount
            payment_status: 'Pending Verification',
            status: 'Pending Approval',
            payment_date: Booking.NOW
        }, { action: 'submit_payment', actorId: req.user.id });
    });

    const updated = await Booking.getById(bookingId);
    res.json({
        success: true,
        message: "Payment details submitted for Admin verification",
        booking: updated
    });
});

// 6. Verify Payment (Admin / Accountant)
exports.verifyPayment = handle('Verify payment', 'Failed to verify payment', async (req, res) => {
    const bookingId = req.params.id;
    const booking = await Booking.getById(bookingId);
    if (!booking) {
        return res.status(404).json({ success: false, message: "Booking not found" });
    }

    if (booking.payment_status === 'Paid') {
        return res.json({ success: true, message: 'Payment is already verified', booking });
    }
    if (booking.payment_status !== 'Pending Verification' || FINISHED.includes(booking.status)) {
        return conflict(res, booking.payment_status === 'Pending'
            ? 'The buyer has not submitted payment details yet.'
            : `Payment cannot be verified while the order is ${booking.status} (payment ${booking.payment_status}).`, booking);
    }
    if (!booking.payment_reference || !String(booking.payment_reference).trim()) {
        return conflict(res, 'Payment cannot be verified without a transaction / UTR reference.', booking);
    }

    // Authoritative payment amount matches order grand total
    const expectedAmount = booking.grand_total;

    await db.withTransaction(async () => {
        await applyTransition(booking, {
            payment_status: 'Paid',
            payment_verified_at: Booking.NOW,
            payment_verified_by: req.user.id,
            payment_amount: expectedAmount,
            status: booking.status === 'Pending Payment' ? 'Pending Approval' : booking.status
        }, { action: 'verify_payment', actorId: req.user.id });
    });

    const updated = await Booking.getById(bookingId);
    res.json({
        success: true,
        message: `Payment of ₹${Number(expectedAmount).toLocaleString('en-IN')} verified successfully`,
        booking: updated
    });
});

// 6b. Reject submitted payment details (Admin / Accountant) — the buyer can resubmit.
exports.rejectPayment = handle('Reject payment', 'Failed to reject payment', async (req, res) => {
    const booking = await Booking.getById(req.params.id);
    if (!booking) {
        return res.status(404).json({ success: false, message: "Booking not found" });
    }
    if (booking.payment_status !== 'Pending Verification' || FINISHED.includes(booking.status)) {
        return conflict(res, 'Only payment details that are awaiting verification can be rejected.', booking);
    }
    const reasonCheck = cleanText(req.body && req.body.reason, { field: 'Reason', max: LIMITS.notes });
    if (reasonCheck.error) {
        return res.status(400).json({ success: false, message: reasonCheck.error });
    }
    const reason = reasonCheck.value || 'Payment could not be verified';

    await db.withTransaction(async () => {
        await applyTransition(booking, {
            payment_status: 'Failed',
            status: 'Pending Payment',
            rejection_reason: reason
        }, { action: 'reject_payment', actorId: req.user.id, note: reason });
    });

    const updated = await Booking.getById(booking.id);
    res.json({ success: true, message: 'Payment details rejected. The buyer can submit them again.', booking: updated });
});

// 7. Accept Booking & Automatically Generate GST Invoice (Admin Only)
exports.acceptBooking = handle('Accept and auto-invoice', 'Failed to accept order and generate invoice', async (req, res) => {
    const bookingId = req.params.id;
    const booking = await Booking.getById(bookingId);
    if (!booking) {
        return res.status(404).json({ success: false, message: "Booking not found" });
    }

    // Idempotency check: If invoice is already linked, return existing invoice without creating duplicates
    if (booking.invoice_id) {
        const existingInv = await Invoice.getById(booking.invoice_id);
        if (existingInv) {
            return res.json({
                success: true,
                message: "Order already accepted and invoiced",
                invoice: existingInv,
                booking
            });
        }
    }

    if (!['Pending Approval', 'Pending Payment'].includes(booking.status)) {
        return conflict(res, `An order that is ${booking.status} cannot be accepted.`, booking);
    }
    // Strict Requirement: Payment MUST be verified before acceptance and invoice creation
    if (booking.payment_status !== 'Paid') {
        return res.status(400).json({
            success: false,
            message: "Payment must be verified as Paid by Admin before the order can be accepted and invoiced."
        });
    }

    // GST: IGST when the buyer's billing state differs from the company's state,
    // otherwise 9% CGST + 9% SGST; computed in whole paise (utils/money.js).
    const companyCode = await getCompanyStateCode();
    const buyerCode = booking.billing_state_code || companyCode;
    const interstate = buyerCode !== companyCode;
    const tax = gstBreakdown(
        safeNumber(booking.taxable_amount) || safeNumber(booking.unit_price) * safeNumber(booking.quantity),
        GST_RATE_PERCENT,
        { interstate }
    );
    if (booking.grand_total != null && round2(booking.grand_total) !== tax.total) {
        // Bookings are priced with the same helper, so this means an older or
        // edited booking; the invoice still carries the correct GST figures.
        console.warn(`acceptBooking: booking ${bookingId} grand_total ${booking.grand_total} differs from invoice total ${tax.total}`);
    }

    let customerId = null;
    if (booking.billing_gstin) {
        const [cust] = await db.execute('SELECT id FROM customers WHERE gst_number = ?', [booking.billing_gstin]);
        if (cust[0]) customerId = cust[0].id;
    }

    // Invoice, line item, booking link and history are written in one
    // transaction: either all exist or none does. nextInvoiceNumber() locks the
    // numbering; the booking link only succeeds while the order is unaccepted,
    // so a double click cannot create two invoices.
    let invoiceId;
    let invoiceNumber;
    try {
        ({ invoiceId, invoiceNumber } = await db.withTransaction(async () => {
            const number = await nextInvoiceNumber();

            const newInvoiceId = await Invoice.create({
                invoice_number: number,
                customer_id: customerId,
                customer_name: booking.billing_name || booking.customer_name || 'Valued Buyer',
                gst_number: booking.billing_gstin || 'URP (Unregistered / Plant Booking)',
                address: booking.billing_address || booking.delivery_address || 'Plant Gate Dispatch, Antri, Gwalior',
                phone: 'Contact On File',
                invoice_date: todayLocal(),
                taxable_amount: tax.taxable,
                cgst: tax.cgst,
                sgst: tax.sgst,
                igst: tax.igst,
                total_amount: tax.total,
                payment_status: 'Paid',
                booking_id: booking.id,
                order_ref: booking.order_ref || null,
                place_of_supply: gst.placeOfSupply(buyerCode)
            });

            await InvoiceItem.create({
                invoice_id: newInvoiceId,
                product_description: `${booking.product_type} (Recovered Secondary Commodity)`,
                quantity: safeNumber(booking.quantity),
                rate: safeNumber(booking.unit_price),
                taxable_amount: tax.taxable,
                cgst: tax.cgst,
                sgst: tax.sgst,
                igst: tax.igst,
                total_amount: tax.total,
                hsn_code: HSN[booking.product_type] || '3811',
                unit: UNITS[booking.product_type] || 'units'
            });

            const linked = await Booking.linkInvoice(bookingId, {
                invoice_id: newInvoiceId,
                invoice_number: number
            });
            if (linked !== 1) {
                const conflictErr = new Error('Booking was invoiced by another request');
                conflictErr.code = 'ALREADY_INVOICED';
                throw conflictErr;
            }
            await Booking.logEvent({
                booking_id: booking.id, action: 'accept',
                from_status: booking.status, to_status: 'Accepted',
                from_payment_status: 'Paid', to_payment_status: 'Paid',
                actor_id: req.user.id, note: `Invoice ${number}`
            });
            return { invoiceId: newInvoiceId, invoiceNumber: number };
        }));
    } catch (txErr) {
        if (txErr.code === 'ALREADY_INVOICED') {
            // Everything from this attempt was rolled back. If another request
            // invoiced the order, return that invoice (idempotent); otherwise the
            // order changed state in the meantime.
            const current = await Booking.getById(bookingId);
            const existingInv = current && current.invoice_id ? await Invoice.getById(current.invoice_id) : null;
            if (existingInv) {
                return res.json({
                    success: true,
                    message: "Order already accepted and invoiced",
                    invoice: existingInv,
                    booking: current
                });
            }
            return conflict(res, STALE_MESSAGE, current);
        }
        throw txErr;
    }

    const createdInvoice = await Invoice.getById(invoiceId);
    const updatedBooking = await Booking.getById(bookingId);

    res.json({
        success: true,
        message: `Order accepted and GST Tax Invoice ${invoiceNumber} generated successfully!`,
        invoice: createdInvoice,
        booking: updatedBooking
    });
});

// 8. Reject Booking (Admin / Accountant) — only before it ships.
exports.rejectBooking = handle('Reject booking', 'Failed to reject order', async (req, res) => {
    const bookingId = req.params.id;
    const booking = await Booking.getById(bookingId);
    if (!booking) {
        return res.status(404).json({ success: false, message: "Booking not found" });
    }

    if (booking.status === 'Rejected') {
        return res.json({ success: true, message: "Order has already been rejected", booking });
    }
    if (!BEFORE_SHIPPING.includes(booking.status)) {
        return conflict(res, `An order that is ${booking.status} cannot be rejected.`, booking);
    }

    const reasonCheck = cleanText(req.body && req.body.reason, { field: 'Reason', max: LIMITS.notes });
    if (reasonCheck.error) {
        return res.status(400).json({ success: false, message: reasonCheck.error });
    }
    const reason = reasonCheck.value || 'Order rejected by plant administration';

    await closeBeforeShipping(booking, 'Rejected', reason, req.user.id);
    const updated = await Booking.getById(bookingId);

    res.json({
        success: true,
        message: updated.refund_due ? "Order has been rejected. The payment is marked for refund." : "Order has been rejected",
        booking: updated
    });
});

// 9. Update order status (Admin / Accountant): Processing, Shipped, Completed, Cancelled.
const STATUS_RULES = {
    'Processing': { from: ['Accepted'] },
    'Shipped': { from: ['Accepted', 'Processing'] },
    'Completed': { from: ['Shipped'] },
    'Cancelled': { from: BEFORE_SHIPPING }
};
const USE_ACTION = {
    'Accepted': 'Use "Accept" to accept a paid order; it also issues the GST invoice.',
    'Rejected': 'Use "Reject" to reject an order.',
    'Pending Payment': 'An order cannot be moved back to Pending Payment.',
    'Pending Approval': 'An order moves to Pending Approval when the buyer submits payment.'
};

exports.updateBookingStatus = handle('Update status', 'Status update failed', async (req, res) => {
    const { id } = req.params;
    const { status, reason } = req.body;

    const booking = await Booking.getById(id);
    if (!booking) {
        return res.status(404).json({ success: false, message: "Booking not found" });
    }

    // Enforce valid lifecycle transitions
    const validStatuses = ['Pending Payment', 'Pending Approval', 'Accepted', 'Processing', 'Shipped', 'Completed', 'Rejected', 'Cancelled'];
    if (!validStatuses.includes(status)) {
        return res.status(400).json({ success: false, message: `Invalid status. Allowed: ${validStatuses.join(', ')}` });
    }

    const reasonCheck = cleanText(reason, { field: 'Reason', max: LIMITS.notes });
    if (reasonCheck.error) {
        return res.status(400).json({ success: false, message: reasonCheck.error });
    }
    const cleanReason = reasonCheck.value || null;

    // Repeating the current status is harmless (double clicks).
    if (booking.status === status) {
        return res.json({ success: true, message: `Order is already marked as ${booking.status}`, booking });
    }

    const rule = STATUS_RULES[status];
    if (!rule) {
        return conflict(res, USE_ACTION[status] || `Status cannot be set to ${status}.`, booking);
    }
    if (!rule.from.includes(booking.status)) {
        return conflict(res, `An order that is ${booking.status} cannot be marked ${status}.`, booking);
    }

    // ── CANCEL (before shipping) ──────────────────────────────────────────
    if (status === 'Cancelled') {
        await closeBeforeShipping(booking, 'Cancelled', cleanReason || 'Order cancelled', req.user.id);
        const updated = await Booking.getById(id);
        return res.json({
            success: true,
            message: updated.refund_due ? 'Order cancelled. The payment is marked for refund.' : 'Order cancelled',
            booking: updated
        });
    }

    // ── SHIPMENT & INVENTORY DEDUCTION ───────────────────────────────────
    if (status === 'Shipped') {
        if (booking.payment_status !== 'Paid' || !booking.invoice_id) {
            return conflict(res, 'Only paid orders with an invoice can be shipped.', booking);
        }

        // 1. Resolve commodity and stock mapping
        const prodType = String(booking.product_type || '').toLowerCase();
        let stockKey = 'oil';
        let commodityDisplayName = 'Pyrolysis Oil';
        let commodityUnit = 'L';
        let salesProductType = 'Oil';

        if (prodType.includes('oil')) {
            stockKey = 'oil';
            commodityDisplayName = 'Pyrolysis Oil';
            commodityUnit = 'L';
            salesProductType = 'Oil';
        } else if (prodType.includes('carbon')) {
            stockKey = 'carbon';
            commodityDisplayName = 'Carbon Black';
            commodityUnit = 'kg';
            salesProductType = 'Carbon Black';
        } else if (prodType.includes('steel') || prodType.includes('wire')) {
            stockKey = 'steel';
            commodityDisplayName = 'Recovered Steel Wire';
            commodityUnit = 'kg';
            salesProductType = 'Steel';
        }

        const requiredQty = Number(booking.quantity || 0);
        const orderRef = booking.order_ref || (`#BK-${String(booking.id).padStart(4, '0')}`);
        const movementDesc = `Order ${orderRef} | ${booking.customer_name || 'Buyer'} | Shipped`;

        // 2–3. Stock check, stock movement, status change and history in one
        // transaction. The 'stock' lock makes concurrent shipments check stock
        // one at a time (no overselling), and markShipped only succeeds once per
        // order and only from Accepted/Processing (no double deduction).
        const outcome = await db.withTransaction(async (tx) => {
            await tx.lock('stock');

            const currentStock = await inventoryService.getCurrentStock();
            const availableStock = Number(currentStock[stockKey] || 0);
            if (availableStock < requiredQty) {
                return { insufficient: true, availableStock };
            }

            const marked = await Booking.markShipped(id, { reason: cleanReason });
            if (marked !== 1) {
                return { alreadyShipped: true };
            }

            await Sales.create({
                product_type: salesProductType,
                quantity: requiredQty,
                price_per_unit: Number(booking.unit_price || 0),
                buyer: movementDesc,
                date: todayLocal(),
                booking_id: booking.id
            });
            await Booking.logEvent({
                booking_id: booking.id, action: 'ship', from_status: booking.status, to_status: 'Shipped',
                from_payment_status: booking.payment_status, to_payment_status: booking.payment_status,
                actor_id: req.user.id, note: cleanReason
            });
            return { shipped: true };
        });

        if (outcome.insufficient) {
            const availableStock = outcome.availableStock;
            return res.status(400).json({
                success: false,
                message: `Insufficient stock for shipment: Available ${commodityDisplayName} stock is ${availableStock.toLocaleString('en-IN')} ${commodityUnit}, but required quantity is ${requiredQty.toLocaleString('en-IN')} ${commodityUnit}. Shipment cannot be processed.`
            });
        }
        if (outcome.alreadyShipped) {
            const current = await Booking.getById(id);
            if (current && (current.status === 'Shipped' || current.status === 'Completed')) {
                return res.json({
                    success: true,
                    message: `Order is already marked as ${current.status}`,
                    booking: current
                });
            }
            return conflict(res, STALE_MESSAGE, current);
        }

        const updated = await Booking.getById(id);
        return res.json({
            success: true,
            message: `Order marked as Shipped. Deducted ${requiredQty.toLocaleString('en-IN')} ${commodityUnit} from ${commodityDisplayName} stock.`,
            booking: updated
        });
    }

    // ── PROCESSING / COMPLETED ────────────────────────────────────────────
    await db.withTransaction(async () => {
        const set = { status };
        if (cleanReason) set.rejection_reason = cleanReason;
        await applyTransition(booking, set, {
            action: status === 'Completed' ? 'complete' : 'process', actorId: req.user.id, note: cleanReason
        });
    });
    const updated = await Booking.getById(id);
    res.json({
        success: true,
        message: status === 'Completed' ? 'Order marked as Completed' : `Status updated to ${status}`,
        booking: updated
    });
});

// 10. Download Invoice PDF for Booking (Buyer own or Admin)
exports.downloadBookingInvoice = async (req, res) => {
    try {
        const bookingId = req.params.id;
        const booking = await Booking.getById(bookingId);
        if (!booking) {
            return res.status(404).json({ success: false, message: "Booking not found" });
        }

        // Access check: Admin, Accountant, or the Buyer who owns the booking
        if (req.user.role !== 'Admin' && req.user.role !== 'Accountant' && booking.user_id !== req.user.id) {
            return res.status(403).json({ success: false, message: "Not authorized to download this invoice" });
        }

        if (!booking.invoice_id) {
            return res.status(404).json({
                success: false,
                message: "Invoice has not been generated for this booking yet."
            });
        }

        const invoice = await Invoice.getById(booking.invoice_id);
        if (!invoice) {
            return res.status(404).json({ success: false, message: "Linked invoice record not found" });
        }

        const items = await InvoiceItem.getByInvoiceId(invoice.id);

        const invoiceData = {
            ...invoice,
            payment_status: invoice.payment_status === 'Cancelled' ? 'Cancelled' : (booking.payment_status || invoice.payment_status || 'Paid'),
            payment_method: booking.payment_method || 'Bank Transfer / NEFT',
            payment_reference: booking.payment_reference || '',
            payment_amount: booking.payment_amount || invoice.total_amount,
            product_type: booking.product_type,
            order_ref: booking.order_ref
        };

        const enrichedItems = items.map(item => ({
            ...item,
            unit: item.unit || UNITS[booking.product_type] || (item.product_description && item.product_description.toLowerCase().includes('oil') ? 'Litre' : 'kg')
        }));

        const pdfBuffer = await generateInvoicePdf(invoiceData, enrichedItems);

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${invoice.invoice_number}.pdf"`);
        res.send(pdfBuffer);
    } catch (err) {
        console.error("Download booking invoice PDF error:", err);
        res.status(500).json({ success: false, message: "Unable to generate invoice PDF" });
    }
};
