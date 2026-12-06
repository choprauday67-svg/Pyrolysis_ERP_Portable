'use strict';

// Phase 5 step 6: order creation, payment, acceptance (with invoicing),
// rejection, status changes and shipping moved to FastAPI
// (backend_py/app/routers/bookings.py). Only the order's invoice PDF stays here
// (pdfmake) until the reports step.
const Booking = require('../models/bookingModel');
const Invoice = require('../models/invoiceModel');
const InvoiceItem = require('../models/invoiceItemModel');
const { generateInvoicePdf } = require('../services/invoicePdfService');

const UNITS = { 'Oil': 'Litre', 'Pyrolysis Oil': 'Litre', 'Carbon Black': 'kg', 'Steel': 'kg', 'Steel Wire': 'kg' };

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
