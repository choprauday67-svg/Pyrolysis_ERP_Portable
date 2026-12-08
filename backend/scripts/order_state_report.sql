-- Read-only report (Phase 3 / C5, H5): orders and invoices in states the
-- Phase 3 rules no longer allow. Changes nothing. PostgreSQL syntax.
-- Run with psql or the Neon SQL editor against a staging branch first.
-- Each row is something for the business to review; none are fixed automatically.

-- 1. Rejected / cancelled orders whose payment was collected and that are not yet
--    marked for refund (created before refund_due existed).
SELECT 'paid order closed without refund flag' AS issue, b.id, b.order_ref, b.status, b.payment_status, b.grand_total::text AS detail
FROM bookings b
WHERE b.status IN ('Rejected', 'Cancelled') AND b.payment_status = 'Paid' AND COALESCE(b.refund_due, 0) = 0

UNION ALL
-- 2. Orders that were rejected / cancelled after shipping (stock already left).
SELECT 'closed after shipping', b.id, b.order_ref, b.status, b.payment_status, 'stock_deducted=1'
FROM bookings b
WHERE b.status IN ('Rejected', 'Cancelled') AND COALESCE(b.stock_deducted, 0) = 1

UNION ALL
-- 3. Accepted / shipped / completed orders that were never paid or never invoiced.
SELECT 'fulfilled without payment or invoice', b.id, b.order_ref, b.status, b.payment_status,
       CASE WHEN b.invoice_id IS NULL THEN 'no invoice' ELSE 'unpaid' END
FROM bookings b
WHERE b.status IN ('Accepted', 'Processing', 'Shipped', 'Completed')
  AND (b.payment_status <> 'Paid' OR b.invoice_id IS NULL)

UNION ALL
-- 4. Shipped / completed orders with no stock movement recorded.
SELECT 'shipped without stock deduction', b.id, b.order_ref, b.status, b.payment_status, 'stock_deducted=0'
FROM bookings b
WHERE b.status IN ('Shipped', 'Completed') AND COALESCE(b.stock_deducted, 0) = 0

UNION ALL
-- 5. Invoices of rejected / cancelled orders that are still live.
SELECT 'live invoice on a closed order', b.id, b.order_ref, b.status, i.payment_status, i.invoice_number
FROM bookings b JOIN invoices i ON i.id = b.invoice_id
WHERE b.status IN ('Rejected', 'Cancelled') AND i.payment_status <> 'Cancelled'

UNION ALL
-- 6. Completed batches without outputs (C4).
SELECT 'completed batch without outputs', bt.id, bt.batch_number, bt.status, NULL, bt.input_tyres::text
FROM batches bt
WHERE bt.status = 'Completed'
  AND (bt.oil_output IS NULL OR bt.carbon_output IS NULL OR bt.steel_output IS NULL
       OR COALESCE(bt.oil_output, 0) + COALESCE(bt.carbon_output, 0) + COALESCE(bt.steel_output, 0) <= 0)

ORDER BY 1, 2;
