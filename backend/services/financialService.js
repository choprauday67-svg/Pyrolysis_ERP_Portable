/**
 * financialService.js
 * ─────────────────────────────────────────────────────────────────────────────
 * SINGLE SOURCE OF TRUTH for all financial calculations in the Pyrolysis ERP.
 *
 * DECISION — Revenue source (revised in Phase 3 / H3, see getFinancialSnapshot):
 *   Revenue = net sales = SUM(invoices.taxable_amount) of issued invoices
 *   (Pending / Paid / Overdue), excluding GST. Gross billed, GST, collected and
 *   receivables are reported alongside.
 *
 *   Rationale:
 *     • The `invoices` table holds formal GST-billed transactions with verified
 *       amounts (taxable + CGST + SGST + IGST = total_amount).
 *     • The `sales` table holds informal dispatch / quantity records that are NOT
 *       necessarily billed or collected; they are used for stock-level tracking.
 *     • Summing BOTH caused a double-count of ₹16,53,522 in the old Dashboard,
 *       inflating revenue from ₹14,27,650 (Analytics) to ₹30,81,172 (Dashboard).
 *     • Draft and Cancelled invoices are excluded (not issued / withdrawn).
 *
 * DECISION — Profit calculation:
 *   Profit = Net sales − TotalExpenses  (operational net profit)
 *   Margin = (Profit / Revenue) × 100
 *
 *   Rationale:
 *     • `expenses` table tracks all operational costs (fuel, labour, maintenance).
 *     • This gives an accurate net profit view consistent across Dashboard and Analytics.
 *
 * DECISION — Inventory (current stock):
 *   Stock[commodity] = TotalProduced(batches, Completed) − TotalSold(sales)
 *   Stock[tyres]     = TotalReceived(inventory.weight) − TotalConsumed(batches)
 *
 * All modules MUST import from this service. Never duplicate these queries.
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use strict';

const db = require('../config/db');
const { round2, toPaise, fromPaise } = require('../utils/money');
const { monthRange } = require('../utils/dateRange');

// ── Per-product estimated production cost (₹/unit) ────────────────────────────
// Used by the Commodity Margins Analytics page to estimate gross margins per product.
// This is NOT used in the top-level Revenue / Profit / Margin KPIs.
const PRODUCTION_COST_PER_UNIT = {
  'Oil':             28,   // ₹28/litre  (sells at ~₹42–46 → ~35% margin)
  'Carbon Black':    18,   // ₹18/kg     (sells at ~₹28–29 → ~37% margin)
  'Steel Wire':      22,   // ₹22/kg     (sells at ~₹35–36 → ~38% margin)
  'Steel':           22,   // ₹22/kg
  'Gas':              8,   // ₹8/unit    (sells at ~₹12 → ~33% margin)
  'Energy Recovery':  7    // ₹7/unit
};
const DEFAULT_UNIT_COST = 25;

// ── Core financial snapshot ────────────────────────────────────────────────────
// Phase 3 / H3 — decided with the owner:
//   revenue (headline)  = NET SALES: SUM(taxable_amount) of ISSUED invoices
//                          (Pending, Paid, Overdue — paid or not), excluding GST.
//   grossBilled          = SUM(total_amount) of issued invoices, GST included
//                          (the figure the dashboard used to call "revenue").
//   gstOutput            = CGST + SGST + IGST on issued invoices (owed to the government).
//   collected            = total_amount of Paid invoices.
//   receivables          = total_amount of Pending + Overdue invoices.
//   netProfit            = net sales − expenses;  marginPct = netProfit / net sales.
// Draft and Cancelled invoices are excluded from every figure.
const ISSUED_SQL = "payment_status IN ('Pending', 'Paid', 'Overdue')";

async function invoiceTotals(extraWhere = '', params = []) {
  const [rows] = await db.execute(
    `SELECT
       COALESCE(SUM(taxable_amount), 0)                                          AS net_sales,
       COALESCE(SUM(cgst + sgst + igst), 0)                                      AS gst_output,
       COALESCE(SUM(total_amount), 0)                                            AS gross_billed,
       COALESCE(SUM(CASE WHEN payment_status = 'Paid' THEN total_amount ELSE 0 END), 0)  AS collected,
       COALESCE(SUM(CASE WHEN payment_status <> 'Paid' THEN total_amount ELSE 0 END), 0) AS receivables,
       COUNT(*)                                                                  AS invoice_count
     FROM invoices WHERE ${ISSUED_SQL}${extraWhere}`,
    params
  );
  return rows[0];
}

function buildSnapshot(inv, expenseTotal) {
  const netSales = round2(Number(inv.net_sales || 0));
  const totalExpenses = round2(Number(expenseTotal || 0));
  const netProfit = fromPaise(toPaise(netSales) - toPaise(totalExpenses));
  const marginPct = netSales > 0 ? Number(((netProfit / netSales) * 100).toFixed(2)) : 0;
  return {
    revenue: netSales,
    netSales,
    gstOutput: round2(Number(inv.gst_output || 0)),
    grossBilled: round2(Number(inv.gross_billed || 0)),
    collected: round2(Number(inv.collected || 0)),
    receivables: round2(Number(inv.receivables || 0)),
    invoiceCount: Number(inv.invoice_count || 0),
    totalExpenses,
    netProfit,
    marginPct,
    revenueBasis: 'net_sales_excl_gst'
  };
}

/**
 * Authoritative financial KPIs used across ALL modules (see the definitions above).
 */
async function getFinancialSnapshot() {
  const inv = await invoiceTotals();
  const [expRows] = await db.execute('SELECT COALESCE(SUM(amount), 0) AS total FROM expenses');
  return buildSnapshot(inv, expRows[0].total);
}

/**
 * The same KPIs for one business-local month (YYYY-MM).
 */
async function getMonthlyFinancialSnapshot(month) {
  const { start, end } = monthRange(month);
  const inv = await invoiceTotals(' AND invoice_date >= ? AND invoice_date < ?', [start, end]);
  const [expRows] = await db.execute(
    'SELECT COALESCE(SUM(amount), 0) AS total FROM expenses WHERE date >= ? AND date < ?',
    [start, end]
  );
  return buildSnapshot(inv, expRows[0].total);
}

/**
 * Returns estimated production cost from sales dispatch records for a specific month.
 */
async function getMonthlyEstimatedProductionCost(month) {
  const [salesRows] = await db.execute(
    "SELECT product_type, SUM(quantity) as qty FROM sales WHERE strftime('%Y-%m', date) = ? GROUP BY product_type",
    [month]
  );
  let estimatedCost = 0;
  salesRows.forEach(row => {
    const unitCost = PRODUCTION_COST_PER_UNIT[row.product_type] ?? DEFAULT_UNIT_COST;
    estimatedCost += Number(row.qty || 0) * unitCost;
  });
  return estimatedCost;
}


// ── Commodity-level analytics (for Analytics / Margins page) ─────────────────
/**
 * Returns per-product sales analytics including revenue, estimated cost, profit,
 * and margin percentage.  Revenue here comes from the `sales` table
 * (quantity × price_per_unit) because the Analytics page shows per-commodity
 * breakdown which is not available from the invoices table.
 *
 * IMPORTANT: This is distinct from the top-level Revenue KPI (which uses invoices).
 * The totals returned here MUST NOT be used as the dashboard revenue figure.
 */
async function getCommodityMargins() {
  const [salesRows] = await db.execute('SELECT * FROM sales ORDER BY date DESC');

  const grouped = {};
  salesRows.forEach(sale => {
    const type    = sale.product_type || 'Unknown';
    const qty     = Number(sale.quantity          || 0);
    const revenue = qty * Number(sale.price_per_unit || 0);

    if (!grouped[type]) {
      grouped[type] = { product: type, quantity: 0, revenue: 0 };
    }
    grouped[type].quantity += qty;
    grouped[type].revenue  += revenue;
  });

  const products = Object.values(grouped).map(item => {
    const unitCost      = PRODUCTION_COST_PER_UNIT[item.product] ?? DEFAULT_UNIT_COST;
    const estimatedCost = item.quantity * unitCost;
    const profit        = item.revenue - estimatedCost;
    const profitPct     = item.revenue > 0
      ? Number(((profit / item.revenue) * 100).toFixed(2))
      : 0;
    return {
      product:           item.product,
      quantity:          Number(item.quantity.toFixed(2)),
      revenue:           Number(item.revenue.toFixed(2)),
      estimated_cost:    Number(estimatedCost.toFixed(2)),
      profit:            Number(profit.toFixed(2)),
      profit_percentage: profitPct
    };
  });

  return products;
}

/**
 * Returns a detailed reconciliation between sales dispatch records and official GST invoices.
 */
async function getRevenueReconciliation() {
  const [revRows] = await db.execute("SELECT COALESCE(SUM(total_amount), 0) AS invoice_total, COALESCE(SUM(taxable_amount), 0) AS invoice_taxable, COALESCE(SUM(cgst + sgst + igst), 0) AS gst_collected FROM invoices WHERE " + ISSUED_SQL);
  const [salesRows] = await db.execute("SELECT COALESCE(SUM(quantity * price_per_unit), 0) AS dispatch_revenue FROM sales");

  const dispatchRevenue = Number(salesRows[0].dispatch_revenue || 0);
  const invoiceTaxable = Number(revRows[0].invoice_taxable || 0);
  const invoiceTotal = Number(revRows[0].invoice_total || 0);
  const gstCollected = Number(revRows[0].gst_collected || 0);
  const uninvoicedDispatchValue = Math.max(0, dispatchRevenue - invoiceTaxable);

  return {
    dispatchRevenue,
    uninvoicedDispatchValue,
    uninvoicedDispatch: uninvoicedDispatchValue, // name the analytics page reads
    variance: fromPaise(toPaise(invoiceTaxable) - toPaise(dispatchRevenue)),
    invoiceTaxable,
    gstCollected,
    invoiceTotal
  };
}

// ── Batch production summary ───────────────────────────────────────────────────
/**
 * Returns aggregated production totals from all completed batches.
 */
async function getProductionSummary() {
  const [rows] = await db.execute(`
    SELECT
      COALESCE(SUM(oil_output),    0) AS total_oil,
      COALESCE(SUM(carbon_output), 0) AS total_carbon,
      COALESCE(SUM(steel_output),  0) AS total_steel,
      COALESCE(SUM(gas_output),    0) AS total_gas,
      COALESCE(SUM(input_tyres),   0) AS total_input,
      COUNT(*)                         AS batch_count,
      AVG(CASE WHEN input_tyres > 0 THEN (oil_output / input_tyres) * 100 ELSE 0 END) AS avg_efficiency
    FROM batches WHERE status = 'Completed'
  `);
  return rows[0];
}

module.exports = {
  getFinancialSnapshot,
  getMonthlyFinancialSnapshot,
  getMonthlyEstimatedProductionCost,
  getCommodityMargins,
  getProductionSummary,
  getRevenueReconciliation,
  PRODUCTION_COST_PER_UNIT,
  DEFAULT_UNIT_COST
};
