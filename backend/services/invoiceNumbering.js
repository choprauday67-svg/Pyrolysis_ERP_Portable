'use strict';

// Invoice numbers (Phase 3 / H5).
// Format is unchanged: INVyyyymm-nnnn (14 characters, within GST's 16-character
// limit), but the month is now the business-local (IST) month and the next
// number comes from invoice_sequences, which only goes up. Previously the next
// number was "last row + 1", so deleting the newest invoice made its number be
// issued again.
//
// Must run inside db.withTransaction (it joins the caller's transaction, or
// opens its own): the 'invoice_number' lock serialises concurrent requests.

const db = require('../config/db');
const { currentMonthLocal } = require('../utils/dateRange');

async function nextInvoiceNumber() {
  return db.withTransaction(async (tx) => {
    await tx.lock('invoice_number');
    const prefix = `INV${currentMonthLocal().replace('-', '')}`;

    await db.execute(
      'INSERT INTO invoice_sequences (prefix, last_value) VALUES (?, 0) ON CONFLICT (prefix) DO NOTHING',
      [prefix]
    );
    const [seqRows] = await db.execute('SELECT last_value FROM invoice_sequences WHERE prefix = ?', [prefix]);

    // Never go below a number that already exists (e.g. invoices created before
    // the counter existed, or by older code during a rollout).
    const [existing] = await db.execute('SELECT invoice_number FROM invoices WHERE invoice_number LIKE ?', [`${prefix}-%`]);
    let maxExisting = 0;
    for (const { invoice_number: num } of existing) {
      const n = Number(String(num).slice(prefix.length + 1));
      if (Number.isInteger(n) && n > maxExisting) maxExisting = n;
    }

    const next = Math.max(Number(seqRows[0].last_value) || 0, maxExisting) + 1;
    await db.execute('UPDATE invoice_sequences SET last_value = ? WHERE prefix = ?', [next, prefix]);
    return `${prefix}-${String(next).padStart(4, '0')}`;
  });
}

module.exports = { nextInvoiceNumber };
