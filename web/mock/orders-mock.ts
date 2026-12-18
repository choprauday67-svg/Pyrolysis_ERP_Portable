/**
 * Development-only mock of the order lifecycle (backend_py/app/routers/bookings.py):
 * create, buyer payment, verify / reject payment, accept (issues an invoice),
 * reject, status (Processing / Shipped / Completed / Cancelled), events and the
 * invoice PDF. Same role rules, messages and 409s as the server, in memory.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { mockSettings, paymentSummary } from "./management-mock.ts";

type Send = (res: ServerResponse, status: number, body: unknown) => void;
type ReadBody = (req: IncomingMessage) => Promise<Record<string, unknown>>;
interface MockUser {
  id: number;
  name: string;
  email: string;
  role: string;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Order = Record<string, any>;
interface Ev {
  id: number;
  booking_id: number;
  action: string;
  from_status: string | null;
  to_status: string | null;
  from_payment_status: string | null;
  to_payment_status: string | null;
  actor_id: number | null;
  actor_name: string | null;
  note: string | null;
  created_at: string;
}

const BEFORE_SHIPPING = ["Pending Payment", "Pending Approval", "Accepted", "Processing"];
const FINISHED = ["Completed", "Rejected", "Cancelled"];
const STATUS_RULES: Record<string, string[]> = {
  Processing: ["Accepted"],
  Shipped: ["Accepted", "Processing"],
  Completed: ["Shipped"],
  Cancelled: BEFORE_SHIPPING,
};
const USE_ACTION: Record<string, string> = {
  Accepted: 'Use "Accept" to accept a paid order; it also issues the GST invoice.',
  Rejected: 'Use "Reject" to reject an order.',
  "Pending Payment": "An order cannot be moved back to Pending Payment.",
  "Pending Approval": "An order moves to Pending Approval when the buyer submits payment.",
};
const VALID = ["Pending Payment", "Pending Approval", "Accepted", "Processing", "Shipped", "Completed", "Rejected", "Cancelled"];
const REF_RE = /^[A-Za-z0-9_/-]{6,40}$/;
const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const COMPANY_STATE = "23";
/** Finished-goods stock the mock ships from (litres / kg). */
const STOCK: Record<string, number> = { Oil: 6240, "Pyrolysis Oil": 6240, "Carbon Black": 420, Steel: 2210, "Steel Wire": 2210 };

const events: Ev[] = [];
let eventId = 0;
let invoiceSeq = 60;
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const now = () => new Date().toISOString();

/** The order's GST invoice as bookings.py hands it to app/pdf/invoice.py (one line, the order's own amounts). */
function orderInvoice(o: Order) {
  const code = String(o.billing_state_code || COMPANY_STATE);
  const inter = code !== COMPANY_STATE;
  const half = r2(o.tax_amount / 2);
  const tax = { cgst: inter ? 0 : half, sgst: inter ? 0 : r2(o.tax_amount - half), igst: inter ? o.tax_amount : 0 };
  const unit = /oil/i.test(o.product_type) ? "Litre" : "kg";
  return {
    kind: "invoice",
    invoice: {
      invoice_number: o.invoice_number,
      invoice_date: String(o.invoice_date ?? o.updated_at ?? o.created_at).slice(0, 10),
      customer_name: o.billing_name || o.customer_name,
      gst_number: o.billing_gstin || "",
      address: o.billing_address || o.delivery_address || "",
      place_of_supply: `${o.billing_state} (${code})`,
      taxable_amount: o.taxable_amount,
      ...tax,
      total_amount: o.grand_total,
      payment_status: o.status === "Cancelled" || o.status === "Rejected" ? "Cancelled" : o.payment_status || "Paid",
      payment_method: o.payment_method || "Bank Transfer / NEFT",
      payment_reference: o.payment_reference || "",
      payment_amount: o.payment_amount || o.grand_total,
      product_type: o.product_type,
      order_ref: o.order_ref,
    },
    items: [{ product_description: o.product_type, hsn_code: /carbon/i.test(o.product_type) ? "28030010" : /steel|wire/i.test(o.product_type) ? "72044900" : /oil/i.test(o.product_type) ? "27101990" : null, quantity: o.quantity, unit, rate: o.unit_price, tax_percent: 18, taxable_amount: o.taxable_amount, ...tax, total_amount: o.grand_total }],
    settings: mockSettings(),
  };
}

function log(o: Order, action: string, user: MockUser | null, from: { status: string; pay: string }, note: string | null = null, at = now()) {
  events.push({
    id: ++eventId,
    booking_id: o.id,
    action,
    from_status: action === "create" ? null : from.status,
    to_status: o.status,
    from_payment_status: action === "create" ? null : from.pay,
    to_payment_status: o.payment_status,
    actor_id: user?.id ?? null,
    actor_name: user?.name ?? null,
    note,
    created_at: at,
  });
}

/** Gives the seeded orders the fields and history the real ones have. */
export function seedOrders(bookings: Order[], users: MockUser[]) {
  const admin = users.find((u) => u.role === "Admin")!;
  for (const b of bookings) {
    const buyer = users.find((u) => u.id === b.user_id) ?? null;
    const paidLike = ["Accepted", "Processing", "Shipped", "Completed"].includes(b.status);
    b.invoice_id = paidLike ? 7000 + b.id : null;
    b.billing_name = b.customer_name;
    b.billing_gstin = b.id % 2 ? "23AAACG1234F1Z5" : "09AABCM4321K1Z2";
    b.billing_state_code = b.billing_gstin.slice(0, 2);
    b.billing_state = b.billing_state_code === "23" ? "Madhya Pradesh" : "Uttar Pradesh";
    b.billing_address = b.delivery_address;
    if (b.status === "Pending Approval") {
      b.payment_reference = `UTR77${b.id}0912`;
      b.payment_date = b.created_at;
    }
    if (b.status === "Cancelled" || b.status === "Rejected") b.payment_status = b.status === "Cancelled" ? "Paid" : "Failed";
    const at = (h: number) => new Date(new Date(b.created_at).getTime() + h * 3_600_000).toISOString();
    events.push({ id: ++eventId, booking_id: b.id, action: "create", from_status: null, to_status: "Pending Payment", from_payment_status: null, to_payment_status: "Pending", actor_id: buyer?.id ?? null, actor_name: buyer?.name ?? b.customer_name, note: null, created_at: b.created_at });
    if (b.status !== "Pending Payment")
      events.push({ id: ++eventId, booking_id: b.id, action: "submit_payment", from_status: "Pending Payment", to_status: "Pending Approval", from_payment_status: "Pending", to_payment_status: "Pending Verification", actor_id: buyer?.id ?? null, actor_name: b.customer_name, note: null, created_at: at(2) });
    if (paidLike) {
      events.push({ id: ++eventId, booking_id: b.id, action: "verify_payment", from_status: "Pending Approval", to_status: "Pending Approval", from_payment_status: "Pending Verification", to_payment_status: "Paid", actor_id: 2, actor_name: "Asha Accountant", note: null, created_at: at(5) });
      events.push({ id: ++eventId, booking_id: b.id, action: "accept", from_status: "Pending Approval", to_status: "Accepted", from_payment_status: "Paid", to_payment_status: "Paid", actor_id: admin.id, actor_name: admin.name, note: `Invoice ${b.invoice_number}`, created_at: at(6) });
    }
    if (b.status === "Rejected")
      events.push({ id: ++eventId, booking_id: b.id, action: "reject", from_status: "Pending Approval", to_status: "Rejected", from_payment_status: "Pending Verification", to_payment_status: "Failed", actor_id: admin.id, actor_name: admin.name, note: b.rejection_reason, created_at: at(8) });
    if (b.status === "Cancelled") {
      b.rejection_reason = "Buyer withdrew the order.";
      events.push({ id: ++eventId, booking_id: b.id, action: "cancel", from_status: "Accepted", to_status: "Cancelled", from_payment_status: "Paid", to_payment_status: "Paid", actor_id: admin.id, actor_name: admin.name, note: b.rejection_reason, created_at: at(9) });
    }
  }
}

export async function handleOrders(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  user: MockUser,
  readBody: ReadBody,
  send: Send,
  bookings: Order[],
  rates: { product_type: string; unit_price: number }[],
  pdf: (title: string) => Buffer,
  render?: (request: Record<string, unknown>) => Buffer | null,
): Promise<boolean> {
  const m = req.method ?? "GET";
  const staff = user.role === "Admin" || user.role === "Accountant";
  const deny = () => (send(res, 403, { success: false, message: "Access denied" }), true);
  const bad = (message: string, status = 400) => (send(res, status, { success: false, message }), true);
  const conflict = (message: string, o?: Order) => (send(res, 409, { success: false, message, ...(o ? { booking: o } : {}) }), true);
  const ok = (message: string, o: Order, extra: object = {}) => (send(res, 200, { success: true, message, booking: o, ...extra }), true);

  if (path === "/api/bookings" && m === "POST") {
    if (user.role !== "Buyer" && user.role !== "Admin") return deny();
    const b = await readBody(req);
    const q = parseFloat(String(b.quantity));
    if (!q || q <= 0 || !Number.isFinite(q)) return bad("Invalid quantity for booking");
    const rate = rates.find((r) => r.product_type === b.product_type);
    if (!rate) return bad("Invalid commodity type for booking");
    const gstin = String(b.billing_gstin ?? "").trim().toUpperCase();
    if (gstin && !GSTIN_RE.test(gstin)) return bad("GSTIN must be 15 characters, e.g. 23ABCDE1234F1Z5");
    let code = String(b.billing_state_code ?? "") || COMPANY_STATE;
    if (gstin) {
      if (code && code !== gstin.slice(0, 2)) return bad(`GSTIN ${gstin} belongs to another state`);
      code = gstin.slice(0, 2);
    }
    const taxable = r2(rate.unit_price * q);
    const tax = r2(taxable * 0.18);
    const id = Math.max(...bookings.map((x) => x.id)) + 1;
    const o: Order = {
      id,
      order_ref: `#BK-${String(id).padStart(4, "0")}`,
      user_id: user.id,
      product_type: rate.product_type,
      quantity: q,
      unit_price: rate.unit_price,
      taxable_amount: taxable,
      tax_amount: tax,
      grand_total: r2(taxable + tax),
      payment_status: "Pending",
      payment_method: "UPI",
      payment_reference: null,
      payment_amount: r2(taxable + tax),
      status: "Pending Payment",
      invoice_id: null,
      invoice_number: null,
      generated_invoice_number: null,
      rejection_reason: null,
      delivery_address: String(b.delivery_address ?? "") || null,
      notes: String(b.notes ?? "") || null,
      refund_due: 0,
      created_at: now(),
      customer_name: user.name,
      customer_email: user.email,
      billing_name: String(b.billing_name ?? "") || null,
      billing_gstin: gstin || null,
      billing_address: String(b.billing_address ?? "") || null,
      billing_state_code: code,
      billing_state: code === "23" ? "Madhya Pradesh" : `State ${code}`,
    };
    bookings.unshift(o);
    log(o, "create", user, { status: "", pay: "" });
    return send(res, 201, { success: true, message: "Purchase booking submitted successfully", bookingId: id, booking: o, orderRef: o.order_ref, taxableAmount: taxable, taxAmount: tax, grandTotal: o.grand_total }), true;
  }

  const g = path.match(/^\/api\/bookings\/(\d+)(\/[a-z-]+)?$/);
  if (!g) return false;
  const o = bookings.find((x) => x.id === Number(g[1]));
  const action = g[2] ?? "";
  if (!o) return bad("Booking not found", 404);
  const from = { status: o.status as string, pay: o.payment_status as string };

  if (action === "" && m === "GET") {
    if (!staff && o.user_id !== user.id) return bad("Not authorized to view this booking", 403);
    return send(res, 200, { success: true, data: o }), true;
  }
  if (action === "/events" && m === "GET") {
    if (!staff) return deny();
    return send(res, 200, { success: true, data: events.filter((e) => e.booking_id === o.id) }), true;
  }
  if (action === "/invoice" && m === "GET") {
    if (!staff && o.user_id !== user.id) return bad("Not authorized to download this invoice", 403);
    if (!o.invoice_id) return bad("Invoice has not been generated for this booking yet.", 404);
    res.writeHead(200, { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${o.invoice_number}.pdf"` });
    res.end(render?.(orderInvoice(o)) ?? pdf(`GST invoice ${o.invoice_number} for order ${o.order_ref}`));
    return true;
  }
  if (action === "/payment" && m === "POST") {
    if (user.role !== "Buyer" && user.role !== "Admin") return deny();
    if (o.user_id !== user.id && user.role !== "Admin") return bad("Not authorized to update this booking", 403);
    const b = await readBody(req);
    const ref = typeof b.payment_reference === "string" ? b.payment_reference.trim() : "";
    if (!ref) return bad("Transaction / UTR reference number is required");
    if (!REF_RE.test(ref)) return bad("Transaction / UTR reference must be 6-40 letters, digits, '_', '-' or '/'");
    const allowed = paymentSummary().payment_methods;
    const method = typeof b.payment_method === "string" && b.payment_method.trim() ? b.payment_method.trim() : allowed[0];
    if (!allowed.includes(method)) return bad(`Payment method must be one of: ${allowed.join(", ")}`);
    if (!["Pending", "Failed"].includes(o.payment_status) || !["Pending Payment", "Pending Approval"].includes(o.status)) {
      return conflict(
        o.payment_status === "Pending Verification"
          ? "Payment details were already submitted and are awaiting verification."
          : o.payment_status === "Paid"
            ? "Payment for this order is already verified."
            : `Payment cannot be submitted for an order that is ${o.status}.`,
        o,
      );
    }
    Object.assign(o, { payment_method: method, payment_reference: ref, payment_amount: o.grand_total, payment_status: "Pending Verification", status: "Pending Approval", payment_date: now() });
    log(o, "submit_payment", user, from);
    return ok("Payment details submitted for Admin verification", o);
  }
  if (action === "/verify-payment" && m === "POST") {
    if (!staff) return deny();
    if (o.payment_status === "Paid") return ok("Payment is already verified", o);
    if (o.payment_status !== "Pending Verification" || FINISHED.includes(o.status))
      return conflict(o.payment_status === "Pending" ? "The buyer has not submitted payment details yet." : `Payment cannot be verified while the order is ${o.status} (payment ${o.payment_status}).`, o);
    Object.assign(o, { payment_status: "Paid", payment_verified_at: now(), payment_amount: o.grand_total, status: o.status === "Pending Payment" ? "Pending Approval" : o.status });
    log(o, "verify_payment", user, from);
    return ok(`Payment of ₹${Number(o.grand_total).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} verified successfully`, o);
  }
  if (action === "/reject-payment" && m === "POST") {
    if (!staff) return deny();
    if (o.payment_status !== "Pending Verification" || FINISHED.includes(o.status)) return conflict("Only payment details that are awaiting verification can be rejected.", o);
    const reason = String((await readBody(req)).reason ?? "").trim() || "Payment could not be verified";
    Object.assign(o, { payment_status: "Failed", status: "Pending Payment", rejection_reason: reason });
    log(o, "reject_payment", user, from, reason);
    return ok("Payment details rejected. The buyer can submit them again.", o);
  }
  if (action === "/accept" && m === "POST") {
    if (user.role !== "Admin") return deny();
    if (o.invoice_id) return send(res, 200, { success: true, message: "Order already accepted and invoiced", booking: o }), true;
    if (!["Pending Approval", "Pending Payment"].includes(o.status)) return conflict(`An order that is ${o.status} cannot be accepted.`, o);
    if (o.payment_status !== "Paid") return bad("Payment must be verified as Paid by Admin before the order can be accepted and invoiced.");
    const number = `INV${now().slice(0, 7).replace("-", "")}-${String(++invoiceSeq).padStart(4, "0")}`;
    Object.assign(o, { status: "Accepted", invoice_id: 7000 + o.id, invoice_number: number, generated_invoice_number: number, invoice_date: now().slice(0, 10) });
    log(o, "accept", user, from, `Invoice ${number}`);
    return ok(`Order accepted and GST Tax Invoice ${number} generated successfully!`, o);
  }
  const close = (status: "Rejected" | "Cancelled", reason: string) => {
    Object.assign(o, { status, rejection_reason: reason, refund_due: o.payment_status === "Paid" ? 1 : 0 });
    log(o, status === "Rejected" ? "reject" : "cancel", user, from, reason);
  };
  if (action === "/reject" && m === "POST") {
    if (user.role !== "Admin") return deny();
    if (o.status === "Rejected") return ok("Order has already been rejected", o);
    if (!BEFORE_SHIPPING.includes(o.status)) return conflict(`An order that is ${o.status} cannot be rejected.`, o);
    close("Rejected", String((await readBody(req)).reason ?? "").trim() || "Order rejected by plant administration");
    return ok(o.refund_due ? "Order has been rejected. The payment is marked for refund." : "Order has been rejected", o);
  }
  if (action === "/refund" && m === "POST") {
    if (user.role !== "Admin") return deny();
    if (!o.refund_due) return conflict("No refund is due for this order.", o);
    const reference = String((await readBody(req)).refund_reference ?? "").trim();
    if (!/^[A-Za-z0-9_/-]{6,40}$/.test(reference)) return bad("Refund UTR / reference must be 6-40 letters, digits, '_', '-' or '/'");
    Object.assign(o, { refund_due: 0, refund_reference: reference, refund_date: now().slice(0, 10), refunded_at: now() });
    log(o, "refund", user, from, `Refund ${reference}`);
    return ok(`Refund ${reference} recorded`, o);
  }
  if (action === "/status" && m === "PATCH") {
    if (user.role !== "Admin") return deny();
    const b = await readBody(req);
    const status = String(b.status ?? "");
    if (!VALID.includes(status)) return bad(`Invalid status. Allowed: ${VALID.join(", ")}`);
    if (o.status === status) return ok(`Order is already marked as ${o.status}`, o);
    const allowed = STATUS_RULES[status];
    if (!allowed) return conflict(USE_ACTION[status] ?? `Status cannot be set to ${status}.`, o);
    if (!allowed.includes(o.status)) return conflict(`An order that is ${o.status} cannot be marked ${status}.`, o);
    if (status === "Cancelled") {
      close("Cancelled", String(b.reason ?? "").trim() || "Order cancelled");
      return ok(o.refund_due ? "Order cancelled. The payment is marked for refund." : "Order cancelled", o);
    }
    if (status === "Shipped") {
      if (o.payment_status !== "Paid" || !o.invoice_id) return conflict("Only paid orders with an invoice can be shipped.", o);
      const have = STOCK[o.product_type] ?? 0;
      if (have < o.quantity) return conflict(`Not enough ${o.product_type} in stock: ${have} available, ${o.quantity} needed.`, o);
      STOCK[o.product_type] = have - o.quantity;
      Object.assign(o, { status: "Shipped", shipped_at: now(), stock_deducted: 1 });
      log(o, "ship", user, from);
      return ok(`Order marked as Shipped. Deducted ${Number(o.quantity).toLocaleString("en-IN")} ${/oil/i.test(o.product_type) ? "L" : "kg"} from ${o.product_type} stock.`, o);
    }
    o.status = status;
    log(o, status === "Completed" ? "complete" : "process", user, from);
    return ok(status === "Completed" ? "Order marked as Completed" : `Status updated to ${status}`, o);
  }
  return false;
}
