'use strict';

const Booking = require('../models/bookingModel');
const { cleanText, isValidPaymentReference, LIMITS } = require('../utils/validation');
const Rates = require('../models/ratesModel');
const Invoice = require('../models/invoiceModel');
const InvoiceItem = require('../models/invoiceItemModel');
const Customer = require('../models/customerModel');
const Sales = require('../models/salesModel');
const db = require('../config/db');
const { todayLocal } = require('../utils/dateRange');
const inventoryService = require('../services/inventoryService');
const { generateInvoicePdf } = require('../services/invoicePdfService');

const safeNumber = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
// Money is rounded and taxed in whole paise (utils/money.js), not with float maths.
const { round2, gstBreakdown } = require('../utils/money');
const GST_RATE_PERCENT = 18;

const createInvoiceNumber = async () => {
  const lastNumber = await Invoice.getLastInvoiceNumber();
  const prefix = `INV${new Date().toISOString().slice(0, 7).replace('-', '')}`;
  if (!lastNumber || !lastNumber.startsWith(prefix)) {
    return `${prefix}-0001`;
  }
  const parts = lastNumber.split('-');
  const lastSeq = parseInt(parts[1], 10) || 0;
  return `${prefix}-${String(lastSeq + 1).padStart(4, '0')}`;
};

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

        const unitRate = await Rates.getRate(product_type);
        if (!unitRate) {
            return res.status(400).json({ success: false, message: "Invalid commodity type for booking" });
        }

        // Authoritative Backend Calculation
        const rate = parseFloat(unitRate);
        // 18% GST as 9% CGST + 9% SGST, each rounded to the paisa — the same
        // split the invoice uses on acceptance, so invoice total = amount paid.
        const gst = gstBreakdown(rate * numQty, GST_RATE_PERCENT);
        const taxableAmount = gst.taxable;
        const taxAmount = gst.tax;
        const grandTotal = gst.total;

        // Initial state
        let paymentStatus = 'Pending';
        let orderStatus = 'Pending Payment';
        const cleanRef = payment_reference && typeof payment_reference === 'string' ? payment_reference.trim() : null;
        if (cleanRef) {
            paymentStatus = 'Pending Verification';
            orderStatus = 'Pending Approval';
        }

        const bookingId = await Booking.create({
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
            notes: notes || null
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

// 5. Submit Payment Details (Buyer)
exports.submitPayment = async (req, res) => {
    try {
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

        // The authoritative amount is the booking's grand_total
        const paymentAmount = booking.grand_total;

        await Booking.submitPayment(bookingId, {
            payment_method: payment_method || booking.payment_method || 'Bank Transfer / NEFT',
            payment_reference: payment_reference.trim(),
            payment_amount: paymentAmount
        });

        const updated = await Booking.getById(bookingId);
        res.json({ 
            success: true, 
            message: "Payment details submitted for Admin verification", 
            booking: updated 
        });
    } catch (err) {
        console.error("Submit payment error:", err);
        res.status(500).json({ success: false, message: "Failed to submit payment details" });
    }
};

// 6. Verify Payment (Admin Only)
exports.verifyPayment = async (req, res) => {
    try {
        const bookingId = req.params.id;
        const booking = await Booking.getById(bookingId);
        if (!booking) {
            return res.status(404).json({ success: false, message: "Booking not found" });
        }

        // Authoritative payment amount matches order grand total
        const expectedAmount = booking.grand_total;

        await Booking.verifyPayment(bookingId, {
            verified_by: req.user.id,
            payment_amount: expectedAmount
        });

        const updated = await Booking.getById(bookingId);
        res.json({ 
            success: true, 
            message: `Payment of ₹${Number(expectedAmount).toLocaleString('en-IN')} verified successfully`, 
            booking: updated 
        });
    } catch (err) {
        console.error("Verify payment error:", err);
        res.status(500).json({ success: false, message: "Failed to verify payment" });
    }
};

// 7. Accept Booking & Automatically Generate GST Invoice (Admin Only)
exports.acceptBooking = async (req, res) => {
    try {
        const bookingId = req.params.id;
        const booking = await Booking.getById(bookingId);
        if (!booking) {
            return res.status(404).json({ success: false, message: "Booking not found" });
        }

        // Strict Requirement: Payment MUST be verified before acceptance and invoice creation
        if (booking.payment_status !== 'Paid') {
            return res.status(400).json({ 
                success: false, 
                message: "Payment must be verified as Paid by Admin before the order can be accepted and invoiced." 
            });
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

        // Amounts are converted explicitly: on PostgreSQL they used to arrive as
        // strings, and taxable + cgst + sgst concatenated them, so the invoice
        // total silently dropped the tax (C3).
        // 9% CGST + 9% SGST, computed in whole paise (utils/money.js).
        const gst = gstBreakdown(
            safeNumber(booking.taxable_amount) || safeNumber(booking.unit_price) * safeNumber(booking.quantity),
            GST_RATE_PERCENT
        );
        const taxable = gst.taxable;
        const cgst = gst.cgst;
        const sgst = gst.sgst;
        const totalAmount = gst.total;
        if (booking.grand_total != null && round2(booking.grand_total) !== totalAmount) {
            // Bookings are priced with the same helper, so this means an older or
            // edited booking; the invoice still carries the correct GST figures.
            console.warn(`acceptBooking: booking ${bookingId} grand_total ${booking.grand_total} differs from invoice total ${totalAmount}`);
        }

        // 2. Check/create customer directory entry if not existing
        let customerId = null;
        try {
            if (Customer && Customer.getByGst) {
                const existingCust = await Customer.getByGst(booking.customer_name);
                if (existingCust) customerId = existingCust.id;
            }
        } catch (_) {}

        const hsnMap = {
            'Oil': '3811',
            'Pyrolysis Oil': '3811',
            'Carbon Black': '2803',
            'Steel': '7204',
            'Steel Wire': '7204'
        };
        const unitMap = {
            'Oil': 'Litre',
            'Pyrolysis Oil': 'Litre',
            'Carbon Black': 'kg',
            'Steel': 'kg',
            'Steel Wire': 'kg'
        };

        const hsn = hsnMap[booking.product_type] || '3811';
        const unit = unitMap[booking.product_type] || 'units';

        // Invoice, line item and booking link are written in one transaction:
        // either all three exist or none does. The invoice_number lock stops two
        // requests from taking the same number; the booking link only succeeds
        // while the booking has no invoice, so a double click cannot create two.
        let invoiceId;
        let invoiceNumber;
        try {
            ({ invoiceId, invoiceNumber } = await db.withTransaction(async (tx) => {
                await tx.lock('invoice_number');
                const number = await createInvoiceNumber();

                // 3. Create Invoice Record
                const newInvoiceId = await Invoice.create({
                    invoice_number: number,
                    customer_id: customerId,
                    customer_name: booking.customer_name || 'Valued Buyer',
                    gst_number: 'URP (Unregistered / Plant Booking)',
                    address: booking.delivery_address || 'Plant Gate Dispatch, Antri, Gwalior',
                    phone: 'Contact On File',
                    invoice_date: todayLocal(),
                    taxable_amount: taxable,
                    cgst,
                    sgst,
                    igst: 0,
                    total_amount: totalAmount,
                    payment_status: 'Paid'
                });

                // 4. Create Invoice Item (Line item matching commodity)
                await InvoiceItem.create({
                    invoice_id: newInvoiceId,
                    product_description: `${booking.product_type} (Recovered Secondary Commodity)`,
                    quantity: safeNumber(booking.quantity),
                    rate: safeNumber(booking.unit_price),
                    taxable_amount: taxable,
                    cgst,
                    sgst,
                    igst: 0,
                    total_amount: totalAmount
                });

                // 5. Link Invoice to Booking and transition status to 'Accepted'
                const linked = await Booking.linkInvoice(bookingId, {
                    invoice_id: newInvoiceId,
                    invoice_number: number
                });
                if (linked !== 1) {
                    const conflict = new Error('Booking was invoiced by another request');
                    conflict.code = 'ALREADY_INVOICED';
                    throw conflict;
                }
                return { invoiceId: newInvoiceId, invoiceNumber: number };
            }));
        } catch (txErr) {
            if (txErr.code === 'ALREADY_INVOICED') {
                // Everything from this attempt was rolled back; return the invoice
                // the other request created, as the idempotency check above does.
                const current = await Booking.getById(bookingId);
                const existingInv = current && current.invoice_id ? await Invoice.getById(current.invoice_id) : null;
                return res.json({
                    success: true,
                    message: "Order already accepted and invoiced",
                    invoice: existingInv,
                    booking: current
                });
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
    } catch (err) {
        console.error("Accept and auto-invoice error:", err);
        res.status(500).json({ success: false, message: "Failed to accept order and generate invoice" });
    }
};

// 8. Reject Booking (Admin Only)
exports.rejectBooking = async (req, res) => {
    try {
        const bookingId = req.params.id;
        const booking = await Booking.getById(bookingId);
        if (!booking) {
            return res.status(404).json({ success: false, message: "Booking not found" });
        }

        const { reason } = req.body;
        await Booking.updateStatus(bookingId, 'Rejected', reason || 'Order rejected by plant administration');
        const updated = await Booking.getById(bookingId);

        res.json({ 
            success: true, 
            message: "Order has been rejected", 
            booking: updated 
        });
    } catch (err) {
        console.error("Reject booking error:", err);
        res.status(500).json({ success: false, message: "Failed to reject booking" });
    }
};

// 9. Update Lifecycle Status (Admin Only — Shipped / Completed / Cancelled)
exports.updateBookingStatus = async (req, res) => {
    try {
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

        // ── SHIPMENT & INVENTORY DEDUCTION ───────────────────────────────────
        if (status === 'Shipped') {
            // Idempotency: If already Shipped or Completed or stock already deducted, do not deduct again
            if (booking.status === 'Shipped' || booking.status === 'Completed' || booking.stock_deducted === 1) {
                return res.json({ 
                    success: true, 
                    message: `Order is already marked as ${booking.status}`, 
                    booking 
                });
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

            // 2–3. Stock check, stock movement and status change in one transaction.
            // The 'stock' lock makes concurrent shipments check stock one at a time
            // (no overselling), and markShipped only succeeds once per booking
            // (no double deduction). Any failure rolls everything back.
            const outcome = await db.withTransaction(async (tx) => {
                await tx.lock('stock');

                const currentStock = await inventoryService.getCurrentStock();
                const availableStock = Number(currentStock[stockKey] || 0);
                if (availableStock < requiredQty) {
                    return { insufficient: true, availableStock };
                }

                const marked = await Booking.markShipped(id, { reason });
                if (marked !== 1) {
                    return { alreadyShipped: true };
                }

                await Sales.create({
                    product_type: salesProductType,
                    quantity: requiredQty,
                    price_per_unit: Number(booking.unit_price || 0),
                    buyer: movementDesc,
                    date: todayLocal()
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
                return res.json({
                    success: true,
                    message: `Order is already marked as ${current ? current.status : 'Shipped'}`,
                    booking: current
                });
            }

            const updated = await Booking.getById(id);
            return res.json({ 
                success: true, 
                message: `Order marked as Shipped. Deducted ${requiredQty.toLocaleString('en-IN')} ${commodityUnit} from ${commodityDisplayName} stock.`, 
                booking: updated 
            });
        }

        // ── ORDER COMPLETED (Do NOT deduct stock again) ───────────────────────
        if (status === 'Completed') {
            if (booking.status === 'Completed') {
                return res.json({ 
                    success: true, 
                    message: "Order is already marked as Completed", 
                    booking 
                });
            }
            await Booking.updateStatus(id, 'Completed', reason);
            const updated = await Booking.getById(id);
            return res.json({ 
                success: true, 
                message: `Order marked as Completed`, 
                booking: updated 
            });
        }

        // Other status transitions
        await Booking.updateStatus(id, status, reason);
        const updated = await Booking.getById(id);
        res.json({ success: true, message: `Status updated to ${status}`, booking: updated });
    } catch (err) {
        console.error("Update status error:", err);
        res.status(500).json({ success: false, message: err.message || "Status update failed" });
    }
};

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
        
        const unitMap = {
            'Oil': 'Litre',
            'Pyrolysis Oil': 'Litre',
            'Carbon Black': 'kg',
            'Steel': 'kg',
            'Steel Wire': 'kg'
        };

        const invoiceData = {
            ...invoice,
            payment_status: booking.payment_status || invoice.payment_status || 'Paid',
            payment_method: booking.payment_method || 'Bank Transfer / NEFT',
            payment_reference: booking.payment_reference || '',
            payment_amount: booking.payment_amount || invoice.total_amount,
            product_type: booking.product_type,
            order_ref: booking.order_ref
        };

        const enrichedItems = items.map(item => ({
            ...item,
            unit: item.unit || unitMap[booking.product_type] || (item.product_description && item.product_description.toLowerCase().includes('oil') ? 'Litre' : 'kg')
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

