// Phase 5 step 5: the invoice list, create, edit, issue, status, cancel and
// delete handlers moved to FastAPI (backend_py/app/routers/invoices.py). Only
// the PDF download stays here (pdfmake) until the reports step.
const Invoice = require('../models/invoiceModel');
const InvoiceItem = require('../models/invoiceItemModel');
const Booking = require('../models/bookingModel');
const { generateInvoicePdf } = require('../services/invoicePdfService');

const isCancelled = (inv) => inv.payment_status === 'Cancelled';

exports.downloadInvoicePdf = async (req, res) => {
  try {
    const invoice = await Invoice.getById(req.params.id);
    if (!invoice) {
      return res.status(404).json({ success: false, message: 'Invoice not found' });
    }

    const items = await InvoiceItem.getByInvoiceId(invoice.id);
    let invoiceData = invoice;
    try {
      const linkedBooking = await Booking.getByInvoiceId(invoice.id);
      if (linkedBooking) {
        invoiceData = {
          ...invoice,
          // A cancelled invoice stays "Cancelled" on the PDF whatever the order says.
          payment_status: isCancelled(invoice) ? 'Cancelled' : (linkedBooking.payment_status || invoice.payment_status),
          payment_method: linkedBooking.payment_method || invoice.payment_method,
          payment_reference: linkedBooking.payment_reference || '',
          payment_amount: linkedBooking.payment_amount || invoice.total_amount,
          order_ref: linkedBooking.order_ref,
          product_type: linkedBooking.product_type
        };
      }
    } catch (_) {}

    const pdfBuffer = await generateInvoicePdf(invoiceData, items);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${invoice.invoice_number}.pdf"`);
    res.send(pdfBuffer);
  } catch (err) {
    console.error('Invoice PDF error:', err);
    if (err.message && err.message.includes('Invoice reconciliation failed')) {
      return res.status(400).json({ success: false, message: err.message });
    }
    res.status(500).json({ success: false, message: 'Unable to generate invoice PDF' });
  }
};
