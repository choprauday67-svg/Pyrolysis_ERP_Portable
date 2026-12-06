'use strict';

// SQLite only: Phase 3 columns and tables (mirror of
// migrations/003_phase3_business_rules.sql). Idempotent; called from
// server.js ensureSchema() AFTER the bookings table rebuild, which would
// otherwise drop the new booking columns.
// The bookings.user_id foreign key is not changed on SQLite (that would need a
// table rebuild); userController refuses to delete users who have orders.

function addColumns(rawDb, table, columns) {
  const existing = rawDb.prepare(`PRAGMA table_info(${table})`).all();
  if (!existing.length) return;
  for (const [name, definition] of columns) {
    if (!existing.some((c) => c.name === name)) {
      rawDb.prepare(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`).run();
    }
  }
}

function ensureSqliteBusinessSchema(rawDb) {
  addColumns(rawDb, 'bookings', [
    ['billing_name', 'TEXT'],
    ['billing_gstin', 'TEXT'],
    ['billing_address', 'TEXT'],
    ['billing_state', 'TEXT'],
    ['billing_state_code', 'TEXT'],
    ['refund_due', 'INTEGER NOT NULL DEFAULT 0'],
  ]);
  addColumns(rawDb, 'invoice_items', [
    ['hsn_code', 'TEXT'],
    ['unit', 'TEXT'],
  ]);
  addColumns(rawDb, 'invoices', [
    ['place_of_supply', 'TEXT'],
    ['cancelled_at', 'DATETIME'],
    ['cancel_reason', 'TEXT'],
  ]);
  addColumns(rawDb, 'sales', [
    ['booking_id', 'INTEGER REFERENCES bookings(id) ON DELETE SET NULL'],
  ]);

  rawDb.exec(`
    CREATE TABLE IF NOT EXISTS invoice_sequences (
        prefix     TEXT    PRIMARY KEY,
        last_value INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS booking_events (
        id                  INTEGER PRIMARY KEY AUTOINCREMENT,
        booking_id          INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
        action              TEXT    NOT NULL,
        from_status         TEXT,
        to_status           TEXT,
        from_payment_status TEXT,
        to_payment_status   TEXT,
        actor_id            INTEGER REFERENCES users(id) ON DELETE SET NULL,
        note                TEXT,
        created_at          DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_booking_events_booking ON booking_events(booking_id, created_at);
  `);

  // Seed counters from existing invoice numbers (never lowers a counter).
  const rows = rawDb.prepare("SELECT invoice_number FROM invoices WHERE invoice_number LIKE 'INV%-%'").all();
  const max = {};
  for (const { invoice_number: num } of rows) {
    const m = /^(INV\d{6})-(\d{1,6})$/.exec(num || '');
    if (m) max[m[1]] = Math.max(max[m[1]] || 0, Number(m[2]));
  }
  const upsert = rawDb.prepare(
    'INSERT INTO invoice_sequences (prefix, last_value) VALUES (?, ?) ' +
    'ON CONFLICT(prefix) DO UPDATE SET last_value = MAX(last_value, excluded.last_value)'
  );
  for (const [prefix, value] of Object.entries(max)) upsert.run(prefix, value);
}

module.exports = { ensureSqliteBusinessSchema };
