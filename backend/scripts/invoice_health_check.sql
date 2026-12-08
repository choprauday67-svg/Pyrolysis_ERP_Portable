-- =============================================================================
-- invoice_health_check.sql  (PostgreSQL, READ-ONLY)
-- Phase 2 / C3: lists invoices whose stored totals do not add up.
--
-- Before Phase 2, accepting an order on PostgreSQL computed
--   total = "taxable" + cgst + sgst
-- with taxable as a string, so the total silently dropped the tax.
-- This query only reads. It does not change any invoice: whether and how to
-- correct an issued invoice (credit/debit note, re-issue) is a decision for
-- the business and its accountant.
-- =============================================================================

SELECT
    i.id,
    i.invoice_number,
    i.invoice_date::date                                   AS invoice_date,
    i.customer_name,
    i.taxable_amount,
    i.cgst, i.sgst, i.igst,
    i.total_amount                                         AS stored_total,
    ROUND(i.taxable_amount + i.cgst + i.sgst + i.igst, 2)  AS expected_total,
    ROUND(i.taxable_amount + i.cgst + i.sgst + i.igst, 2) - i.total_amount AS shortfall,
    b.id                                                   AS booking_id,
    b.order_ref,
    b.grand_total                                          AS booking_grand_total,
    CASE
        WHEN i.total_amount <> ROUND(i.taxable_amount + i.cgst + i.sgst + i.igst, 2) THEN 'total <> taxable + tax'
        ELSE 'total <> booking grand total'
    END                                                    AS problem
FROM invoices i
LEFT JOIN bookings b ON b.invoice_id = i.id
WHERE i.total_amount <> ROUND(i.taxable_amount + i.cgst + i.sgst + i.igst, 2)
   OR (b.id IS NOT NULL AND i.total_amount <> b.grand_total)
ORDER BY i.id;
