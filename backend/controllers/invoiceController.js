const Invoice = require('../models/invoiceModel');
const InvoiceItem = require('../models/invoiceItemModel');
const Booking = require('../models/bookingModel');
const Settings = require('../models/settingsModel');
const { generateInvoicePdf } = require('../services/invoicePdfService');
const { nextInvoiceNumber } = require('../services/invoiceNumbering');
const db = require('../config/db');
const { isValidDate } = require('../utils/dateRange');
const { cleanText } = require('../utils/validation');
const gst = require('../utils/gst');

// Money is rounded and taxed in whole paise (utils/money.js), not with float maths.
const { round2, toPaise, percentOfPaise, fromPaise, sumMoney, gstBreakdown } = require('../utils/money');

// ── Invoice lifecycle (Phase 3 / H5) ─────────────────────────────────────────
// Draft      → editable and deletable; carries a temporary DRAFT-… number.
// Pending / Paid / Overdue (issued) → content is locked; only the payment
//              status may change. Never deleted: cancel it instead.
// Cancelled  → final. Keeps its number and records when and why.
// Invoice numbers come from invoice_sequences and are never reused.
const ISSUED = ['Pending', 'Paid', 'Overdue'];
const WRITABLE_STATUSES = ['Draft', ...ISSUED];
const ORDER_FINISHED = ['Completed', 'Rejected', 'Cancelled'];
const MAX_AMOUNT = 9999999999;

const isDraft = (inv) => inv.payment_status === 'Draft';
const isCancelled = (inv) => inv.payment_status === 'Cancelled';

const conflict = (res, message, invoice) =>
  res.status(409).json({ success: false, message, payment_status: invoice ? invoice.payment_status : undefined });

const draftNumber = () => `DRAFT-${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

const safeNumber = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const hasValue = (v) => v !== undefined && v !== null && v !== '';

// interstate: true → IGST, false → CGST+SGST, null → keep the amounts as sent
// (only for older API callers that send amounts without tax_percent).
const normalizeItem = (item, interstate = null) => {
  const quantity = safeNumber(item.quantity);
  const rate = safeNumber(item.rate);

  if (hasValue(item.tax_percent)) {
    // The server works the tax out itself; amounts sent by the client are ignored.
    const b = gstBreakdown(round2(quantity * rate), safeNumber(item.tax_percent), { interstate: Boolean(interstate) });
    return {
      quantity, rate,
      taxable_amount: b.taxable, cgst: b.cgst, sgst: b.sgst, igst: b.igst, total_amount: b.total,
      hsn_code: item.hsn_code || '', unit: item.unit || ''
    };
  }

  const taxable = round2(safeNumber(item.taxable_amount) || quantity * rate);
  let cgst = round2(safeNumber(item.cgst));
  let sgst = round2(safeNumber(item.sgst));
  let igst = round2(safeNumber(item.igst));
  if (!cgst && !sgst && !igst) {
    if (interstate) igst = fromPaise(percentOfPaise(toPaise(taxable), 18));
    else {
      cgst = fromPaise(percentOfPaise(toPaise(taxable), 9));
      sgst = cgst;
    }
  }
  if (igst > 0) {
    cgst = 0;
    sgst = 0;
  }
  return {
    quantity, rate,
    taxable_amount: taxable, cgst, sgst, igst,
    total_amount: sumMoney([taxable, cgst, sgst, igst]),
    hsn_code: item.hsn_code || '', unit: item.unit || ''
  };
};

const validateItems = (items) => {
  const errors = [];
  if (!Array.isArray(items) || items.length === 0) return ['At least one invoice item is required'];
  if (items.length > 200) return ['Too many invoice items (maximum 200)'];
  items.forEach((item, i) => {
    const n = i + 1;
    if (!item || typeof item !== 'object') { errors.push(`Item ${n} is invalid`); return; }
    if (!String(item.product_description || '').trim()) errors.push(`Item ${n}: description is required`);
    // quantity/rate are optional for older callers that send taxable_amount only.
    const num = (v) => (hasValue(v) ? Number(v) : 0);
    const q = num(item.quantity);
    const r = num(item.rate);
    const t = num(item.taxable_amount);
    if (!Number.isFinite(q) || q < 0 || q > MAX_AMOUNT) errors.push(`Item ${n}: quantity must be 0 or more`);
    if (!Number.isFinite(r) || r < 0 || r > MAX_AMOUNT) errors.push(`Item ${n}: rate must be 0 or more`);
    if (!Number.isFinite(t) || t < 0 || t > MAX_AMOUNT) errors.push(`Item ${n}: taxable amount must be 0 or more`);
    if (hasValue(item.tax_percent) && !(q > 0)) errors.push(`Item ${n}: quantity must be greater than 0`);
    else if (!(q > 0) && !(t > 0)) errors.push(`Item ${n}: enter a quantity or a taxable amount`);
    if (hasValue(item.tax_percent)) {
      const t = Number(item.tax_percent);
      if (!Number.isFinite(t) || t < 0 || t > 28) errors.push(`Item ${n}: tax % must be between 0 and 28`);
    }
  });
  return errors;
};

const validateInvoicePayload = (body) => {
  const errors = [];
  if (!body.customer_name) errors.push('Customer name is required');
  if (!body.gst_number) errors.push('GST number is required');
  if (!body.address) errors.push('Address is required');
  if (!body.phone) errors.push('Phone is required');
  if (!body.invoice_date) errors.push('Invoice date is required');
  else if (!isValidDate(String(body.invoice_date).slice(0, 10))) errors.push('Invoice date must be a valid date (YYYY-MM-DD)');
  if (!body.payment_status) body.payment_status = 'Pending';
  if (!WRITABLE_STATUSES.includes(body.payment_status)) {
    errors.push(`Payment status must be one of: ${WRITABLE_STATUSES.join(', ')}`);
  }
  if (body.supply_type !== undefined && !['intra', 'inter'].includes(body.supply_type)) {
    errors.push("Supply type must be 'intra' or 'inter'");
  }
  return errors.concat(validateItems(body.items));
};

// Place of supply = the buyer's GSTIN state. IGST applies when it differs from
// the company's state. If the GSTIN gives no state, the caller's supply_type
// (or, for older callers, IGST amounts on the items) decides.
const resolveSupply = async (body) => {
  const settingsMap = {};
  (await Settings.getAll()).forEach((r) => { settingsMap[r.setting_key] = r.setting_value; });
  const companyState = gst.companyStateCode(settingsMap);
  const gstin = gst.normalizeGstin(body.gst_number);
  const buyerState = gst.isValidGstin(gstin) ? gstin.slice(0, 2) : gst.resolveStateCode(body.state_code || body.state);

  if (buyerState) {
    const interstate = buyerState !== companyState;
    if (body.supply_type && (body.supply_type === 'inter') !== interstate) {
      return {
        error: interstate
          ? `The buyer is in ${gst.stateName(buyerState)}, so this is an inter-state supply (IGST).`
          : `The buyer is in ${gst.stateName(buyerState)}, the same state as the company, so CGST + SGST apply.`
      };
    }
    return { interstate, place_of_supply: gst.placeOfSupply(buyerState) };
  }

  let interstate = null;
  if (body.supply_type) interstate = body.supply_type === 'inter';
  else if ((body.items || []).some((i) => safeNumber(i.igst) > 0)) interstate = true;
  else if ((body.items || []).some((i) => hasValue(i.tax_percent))) interstate = false;
  return { interstate, place_of_supply: interstate === false ? gst.placeOfSupply(companyState) : null };
};

const calculateTotals = (normalized) => {
  // Summed in whole paise, so the header equals the exact sum of its lines.
  const sum = (key) => sumMoney(normalized.map((n) => n[key]));
  return {
    taxable_amount: sum('taxable_amount'),
    cgst: sum('cgst'),
    sgst: sum('sgst'),
    igst: sum('igst'),
    total_amount: sum('total_amount')
  };
};

const writeItems = async (invoiceId, items, normalized) => {
  await InvoiceItem.deleteByInvoiceId(invoiceId);
  for (let i = 0; i < items.length; i += 1) {
    const n = normalized[i];
    await InvoiceItem.create({
      invoice_id: invoiceId,
      product_description: String(items[i].product_description).trim(),
      quantity: n.quantity,
      rate: n.rate,
      taxable_amount: n.taxable_amount,
      cgst: n.cgst,
      sgst: n.sgst,
      igst: n.igst,
      total_amount: n.total_amount,
      hsn_code: n.hsn_code,
      unit: n.unit
    });
  }
};

// Shared by create and Draft edit: validates and prices the request body.
const prepare = async (body) => {
  const errors = validateInvoicePayload(body);
  if (errors.length) return { status: 400, message: errors.join(', ') };
  const supply = await resolveSupply(body);
  if (supply.error) return { status: 400, message: supply.error };
  const normalized = body.items.map((item) => normalizeItem(item, supply.interstate));
  return { supply, normalized, totals: calculateTotals(normalized) };
};

const dateOnly = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v || '').slice(0, 10));
const sameText = (a, b) => String(a || '').trim() === String(b || '').trim();

// True when the request would change an issued invoice's content (anything
// other than its payment status).
const changesContent = (invoice, items, body, prepared) => {
  if (!sameText(invoice.customer_name, body.customer_name)) return true;
  if (!sameText(invoice.gst_number, body.gst_number)) return true;
  if (!sameText(invoice.address, body.address)) return true;
  if (!sameText(invoice.phone, body.phone)) return true;
  if (dateOnly(invoice.invoice_date) !== dateOnly(body.invoice_date)) return true;
  if (hasValue(body.customer_id) && Number(body.customer_id) !== Number(invoice.customer_id)) return true;
  for (const key of ['taxable_amount', 'cgst', 'sgst', 'igst', 'total_amount']) {
    if (toPaise(invoice[key]) !== toPaise(prepared.totals[key])) return true;
  }
  if (items.length !== body.items.length) return true;
  return items.some((stored, i) => {
    const n = prepared.normalized[i];
    return !sameText(stored.product_description, body.items[i].product_description)
      || Number(stored.quantity) !== n.quantity
      || toPaise(stored.rate) !== toPaise(n.rate)
      || toPaise(stored.total_amount) !== toPaise(n.total_amount);
  });
};

exports.getAllInvoices = async (req, res) => {
  try {
    const invoices = await Invoice.getAll();
    res.json({ success: true, invoices });
  } catch (err) {
    console.error('Invoices fetch error:', err);
    res.status(500).json({ success: false, message: 'Unable to fetch invoices' });
  }
};

exports.getInvoiceById = async (req, res) => {
  try {
    const invoice = await Invoice.getById(req.params.id);
    if (!invoice) {
      return res.status(404).json({ success: false, message: 'Invoice not found' });
    }
    const items = await InvoiceItem.getByInvoiceId(invoice.id);
    res.json({ success: true, invoice, items });
  } catch (err) {
    console.error('Invoice fetch error:', err);
    res.status(500).json({ success: false, message: 'Unable to fetch invoice' });
  }
};

exports.getInvoicePreview = async (req, res) => {
  try {
    const invoice = await Invoice.getById(req.params.id);
    if (!invoice) {
      return res.status(404).json({ success: false, message: 'Invoice not found' });
    }
    const items = await InvoiceItem.getByInvoiceId(invoice.id);
    res.json({ success: true, invoice, items, preview: true });
  } catch (err) {
    console.error('Invoice preview error:', err);
    res.status(500).json({ success: false, message: 'Unable to preview invoice' });
  }
};

exports.createInvoice = async (req, res) => {
  try {
    const prepared = await prepare(req.body);
    if (prepared.status) return res.status(prepared.status).json({ success: false, message: prepared.message });
    const { supply, normalized, totals } = prepared;

    // Invoice and its items are written in one transaction. A Draft gets a
    // temporary number; an issued invoice takes the next number in sequence.
    const { invoiceId, invoiceNumber } = await db.withTransaction(async () => {
      const invoiceNumber = req.body.payment_status === 'Draft' ? draftNumber() : await nextInvoiceNumber();
      const invoiceId = await Invoice.create({
        invoice_number: invoiceNumber,
        customer_id: req.body.customer_id,
        customer_name: req.body.customer_name,
        gst_number: req.body.gst_number,
        address: req.body.address,
        phone: req.body.phone,
        invoice_date: String(req.body.invoice_date).slice(0, 10),
        ...totals,
        payment_status: req.body.payment_status,
        place_of_supply: supply.place_of_supply
      });
      await writeItems(invoiceId, req.body.items, normalized);
      return { invoiceId, invoiceNumber };
    });

    const createdInvoice = await Invoice.getById(invoiceId);
    res.status(201).json({ success: true, invoice: createdInvoice, invoice_number: invoiceNumber });
  } catch (err) {
    console.error('Invoice create error:', err);
    res.status(500).json({ success: false, message: 'Unable to create invoice' });
  }
};

exports.updateInvoice = async (req, res) => {
  try {
    const invoice = await Invoice.getById(req.params.id);
    if (!invoice) {
      return res.status(404).json({ success: false, message: 'Invoice not found' });
    }
    if (isCancelled(invoice)) return conflict(res, 'This invoice is cancelled and can no longer be changed.', invoice);

    const prepared = await prepare(req.body);
    if (prepared.status) return res.status(prepared.status).json({ success: false, message: prepared.message });

    if (!isDraft(invoice)) {
      // Issued: only the payment status may change.
      const items = await InvoiceItem.getByInvoiceId(invoice.id);
      if (changesContent(invoice, items, req.body, prepared)) {
        return conflict(res, 'Issued invoices cannot be edited. Cancel this invoice and issue a new one instead; only the payment status can be changed.', invoice);
      }
      if (req.body.payment_status === 'Draft') {
        return conflict(res, 'An issued invoice cannot be turned back into a draft.', invoice);
      }
      if (req.body.payment_status !== invoice.payment_status) {
        await Invoice.update(invoice.id, { payment_status: req.body.payment_status });
      }
      return res.json({ success: true, message: 'Invoice updated' });
    }

    // Draft: full edit; issuing it (a non-Draft status) assigns the real number.
    const { supply, normalized, totals } = prepared;
    let issuedNumber = null;
    const outcome = await db.withTransaction(async () => {
      const [rows] = await db.execute('SELECT payment_status FROM invoices WHERE id = ?', [invoice.id]);
      if (!rows[0] || rows[0].payment_status !== 'Draft') return 'stale';
      await Invoice.update(invoice.id, {
        customer_id: req.body.customer_id,
        customer_name: req.body.customer_name,
        gst_number: req.body.gst_number,
        address: req.body.address,
        phone: req.body.phone,
        invoice_date: String(req.body.invoice_date).slice(0, 10),
        ...totals,
        payment_status: req.body.payment_status,
        place_of_supply: supply.place_of_supply
      });
      await writeItems(invoice.id, req.body.items, normalized);
      if (req.body.payment_status !== 'Draft') {
        issuedNumber = await nextInvoiceNumber();
        await db.execute('UPDATE invoices SET invoice_number = ? WHERE id = ?', [issuedNumber, invoice.id]);
      }
      return 'ok';
    });
    if (outcome === 'stale') return conflict(res, 'This invoice was issued by someone else just now. Refresh and try again.');

    res.json({ success: true, message: issuedNumber ? `Invoice issued as ${issuedNumber}` : 'Invoice updated', invoice_number: issuedNumber || invoice.invoice_number });
  } catch (err) {
    console.error('Invoice update error:', err);
    res.status(500).json({ success: false, message: 'Unable to update invoice' });
  }
};

// PATCH /:id/status { payment_status } — issue a draft, or mark an issued
// invoice Pending / Paid / Overdue.
exports.updateInvoiceStatus = async (req, res) => {
  try {
    const target = req.body ? req.body.payment_status : undefined;
    if (!ISSUED.includes(target)) {
      return res.status(400).json({ success: false, message: `Payment status must be one of: ${ISSUED.join(', ')}. Use Cancel to cancel an invoice.` });
    }
    const invoice = await Invoice.getById(req.params.id);
    if (!invoice) return res.status(404).json({ success: false, message: 'Invoice not found' });
    if (isCancelled(invoice)) return conflict(res, 'This invoice is cancelled and can no longer be changed.', invoice);

    let issuedNumber = null;
    const changed = await db.withTransaction(async () => {
      let r;
      if (isDraft(invoice)) {
        issuedNumber = await nextInvoiceNumber();
        [r] = await db.execute(
          "UPDATE invoices SET payment_status = ?, invoice_number = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND payment_status = 'Draft'",
          [target, issuedNumber, invoice.id]
        );
      } else {
        [r] = await db.execute(
          'UPDATE invoices SET payment_status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND payment_status = ?',
          [target, invoice.id, invoice.payment_status]
        );
      }
      // Someone else changed it first: roll back (the draft's number is released too).
      if (r.affectedRows !== 1) throw Object.assign(new Error('stale'), { code: 'STALE' });
      return true;
    }).catch((e) => { if (e.code === 'STALE') return false; throw e; });
    if (!changed) {
      return conflict(res, 'This invoice was changed by someone else just now. Refresh and try again.', await Invoice.getById(invoice.id));
    }
    const updated = await Invoice.getById(invoice.id);
    res.json({ success: true, message: issuedNumber ? `Invoice issued as ${issuedNumber}` : 'Payment status updated', invoice: updated });
  } catch (err) {
    console.error('Invoice status error:', err);
    res.status(500).json({ success: false, message: 'Unable to update invoice status' });
  }
};

// POST /:id/cancel { reason } — issued invoices are cancelled, never deleted.
exports.cancelInvoice = async (req, res) => {
  try {
    const reasonCheck = cleanText(req.body ? req.body.reason : undefined, { field: 'Reason', max: 500, required: true });
    if (reasonCheck.error) return res.status(400).json({ success: false, message: reasonCheck.error });

    const invoice = await Invoice.getById(req.params.id);
    if (!invoice) return res.status(404).json({ success: false, message: 'Invoice not found' });
    if (isCancelled(invoice)) {
      return res.json({ success: true, message: 'Invoice was already cancelled', invoice, alreadyCancelled: true });
    }
    if (isDraft(invoice)) return conflict(res, 'Drafts are not issued, so they are deleted rather than cancelled.', invoice);

    const order = await Booking.getByInvoiceId(invoice.id);
    if (order && !ORDER_FINISHED.includes(order.status)) {
      return conflict(res, `This invoice belongs to order ${order.order_ref}, which is ${order.status}. Reject or cancel the order instead; that cancels its invoice.`, invoice);
    }

    const changed = await Invoice.cancel(invoice.id, reasonCheck.value);
    if (changed !== 1) return conflict(res, 'This invoice was changed by someone else just now. Refresh and try again.', await Invoice.getById(invoice.id));
    res.json({ success: true, message: `Invoice ${invoice.invoice_number} cancelled`, invoice: await Invoice.getById(invoice.id) });
  } catch (err) {
    console.error('Invoice cancel error:', err);
    res.status(500).json({ success: false, message: 'Unable to cancel invoice' });
  }
};

exports.deleteInvoice = async (req, res) => {
  try {
    const invoice = await Invoice.getById(req.params.id);
    if (!invoice) {
      return res.status(404).json({ success: false, message: 'Invoice not found' });
    }
    if (!isDraft(invoice)) {
      return conflict(res, 'Only draft invoices can be deleted. Issued invoices keep their number; cancel the invoice instead.', invoice);
    }
    const order = invoice.booking_id ? true : Boolean(await Booking.getByInvoiceId(invoice.id));
    if (order) return conflict(res, 'This invoice is linked to an order and cannot be deleted.', invoice);

    const deleted = await db.withTransaction(async () => {
      await InvoiceItem.deleteByInvoiceId(invoice.id);
      const [r] = await db.execute("DELETE FROM invoices WHERE id = ? AND payment_status = 'Draft'", [invoice.id]);
      if (r.affectedRows !== 1) throw Object.assign(new Error('stale'), { code: 'STALE' });
      return true;
    }).catch((e) => { if (e.code === 'STALE') return false; throw e; });
    if (!deleted) return conflict(res, 'This invoice was issued by someone else just now. Refresh and try again.');
    res.json({ success: true, message: 'Invoice deleted' });
  } catch (err) {
    console.error('Invoice delete error:', err);
    res.status(500).json({ success: false, message: 'Unable to delete invoice' });
  }
};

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
