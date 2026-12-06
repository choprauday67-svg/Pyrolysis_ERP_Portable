const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const fs = require('fs');
const path = require('path');
const db = require('./config/db');
const runtime = require('./config/runtime');
const { securityHeaders } = require('./middleware/securityHeaders');
const { inputGuard } = require('./middleware/inputGuard');
const marketTrendService = require('./services/marketTrendService');

dotenv.config();

const app = express();

// Behind Vercel's proxy: use the client address from X-Forwarded-For
// (needed for per-IP login throttling).
app.set('trust proxy', 1);
app.disable('x-powered-by');

// ✅ SECURITY HEADERS
app.use(securityHeaders);

// ✅ CORS CONFIG
// The frontend is served from the same origin, so no CORS is needed by default.
// Other origins can be allowed explicitly: CORS_ORIGINS=https://a.example,https://b.example
// Tokens travel in the Authorization header, so credentials (cookies) are not allowed.
const corsOrigins = (process.env.CORS_ORIGINS || '')
    .split(',')
    .map(o => o.trim())
    .filter(Boolean);
if (corsOrigins.length > 0) {
    app.use(cors({
        origin: corsOrigins,
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        allowedHeaders: ['Content-Type', 'Authorization'],
        credentials: false
    }));
}

// ✅ BODY PARSER WITH LIMITS (largest real request is a few KB)
const BODY_LIMIT = process.env.BODY_LIMIT || '100kb';
app.use(express.json({ limit: BODY_LIMIT }));
app.use(express.urlencoded({ extended: true, limit: BODY_LIMIT }));

// ✅ REJECT HTML MARKUP IN STORED TEXT (all write requests)
app.use(inputGuard);

// ✅ SERVE STATIC FILES (FRONTEND)
const staticRoot = path.join(__dirname, '../frontend');
console.log('🔧 Static root set to:', staticRoot, 'exists:', fs.existsSync(staticRoot));

// ✅ API ROUTES (must be registered before static and fallback)
const authRoutes = require('./routes/authRoutes');
const { registerUser, loginUser } = require('./controllers/authController');

app.use('/api/auth', authRoutes);
app.use('/api', authRoutes);
app.post('/register', registerUser);
app.post('/login', loginUser);
app.use('/api/suppliers', require('./routes/supplierRoutes'));
app.use('/api/settings', require('./routes/settingsRoutes'));
app.use('/api/rates', require('./routes/ratesRoutes'));
app.use('/api/inventory', require('./routes/inventoryRoutes'));
app.use('/api/production', require('./routes/batchRoutes'));
app.use('/api/batches', require('./routes/batchRoutes'));
app.use('/api/sales', require('./routes/salesRoutes'));
app.use('/api/expenses', require('./routes/expenseRoutes'));
app.use('/api/dashboard', require('./routes/dashboardRoutes'));
app.use('/api/bookings', require('./routes/bookingRoutes'));
app.use('/api/market-trends', require('./routes/commodityTrendRoutes'));
app.use('/api/customers', require('./routes/customerRoutes'));
app.use('/api/invoices', require('./routes/invoiceRoutes'));
app.use('/api/analytics', require('./routes/analyticsRoutes'));
app.use('/api/reports', require('./routes/reportRoutes'));
app.use('/api/users', require('./routes/userRoutes'));

// ✅ HEALTH CHECK

app.get('/api/health', (req, res) => res.json({ status: 'OK', routes: 'ACTIVE', db: db.isPostgresDriver() ? 'PostgreSQL' : 'SQLite' }));

// ✅ Explicit marketTrends.js route to ensure static file is served
app.get('/marketTrends.js', (req, res) => {
    const marketPath = path.join(staticRoot, 'marketTrends.js');
    console.log('🧭 marketTrends request, resolved path:', marketPath, 'exists:', fs.existsSync(marketPath));
    res.type('application/javascript');
    return res.sendFile(marketPath);
});

// ✅ Explicit assets route for frontend build files
app.use('/assets', express.static(path.join(staticRoot, 'assets')));

// ✅ Serve general frontend static files
app.use(express.static(staticRoot));

// ✅ SPA FALLBACK (only non-API / non-static frontend routes)
app.get(/^\/(?!api\/|marketTrends\.js$|assets\/).*$/, (req, res) => {
    const indexPath = path.join(staticRoot, 'index.html');
    console.log('🧭 SPA fallback request:', req.path, 'serving', indexPath);
    return res.sendFile(indexPath);
});

// ✅ GLOBAL ERROR HANDLER
app.use((err, req, res, next) => {
    console.error("🔥 ERROR:", err.message || err);
    if (err.type === 'entity.parse.failed') {
        return res.status(400).json({
            success: false,
            message: 'Malformed JSON payload'
        });
    }
    if (err.type === 'entity.too.large') {
        return res.status(413).json({ success: false, message: 'Request is too large' });
    }
    const statusCode = err.status || err.statusCode || 500;
    // Internal error details are logged above, never sent to the client.
    res.status(statusCode).json({
        success: false,
        message: statusCode >= 500 ? 'Internal Server Error' : (err.message || 'Request failed')
    });
});


// ✅ SQLite Schema Migration — non-destructive, only adds missing tables/columns
function ensureSchema() {
    const rawDb = db.getRawDb();
    if (!rawDb) return; // In PostgreSQL mode, schema is managed via schema.pg.sql

    // ── Tables that may not exist in older SQLite databases ──────────────────
    rawDb.exec(`
        CREATE TABLE IF NOT EXISTS customers (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            name       TEXT NOT NULL,
            gst_number TEXT NOT NULL UNIQUE,
            address    TEXT NOT NULL,
            phone      TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS invoices (
            id             INTEGER PRIMARY KEY AUTOINCREMENT,
            invoice_number TEXT    NOT NULL UNIQUE,
            customer_id    INTEGER REFERENCES customers(id) ON DELETE SET NULL,
            customer_name  TEXT    NOT NULL,
            gst_number     TEXT    NOT NULL,
            address        TEXT    NOT NULL,
            phone          TEXT,
            invoice_date   DATETIME NOT NULL,
            taxable_amount REAL    NOT NULL DEFAULT 0,
            cgst           REAL    NOT NULL DEFAULT 0,
            sgst           REAL    NOT NULL DEFAULT 0,
            igst           REAL    NOT NULL DEFAULT 0,
            total_amount   REAL    NOT NULL DEFAULT 0,
            payment_status TEXT    NOT NULL DEFAULT 'Pending',
            created_at     DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at     DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_invoices_date     ON invoices(invoice_date);
        CREATE INDEX IF NOT EXISTS idx_invoices_status   ON invoices(payment_status);
        CREATE INDEX IF NOT EXISTS idx_invoices_customer ON invoices(customer_id);

        CREATE TABLE IF NOT EXISTS invoice_items (
            id                  INTEGER PRIMARY KEY AUTOINCREMENT,
            invoice_id          INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
            product_description TEXT    NOT NULL,
            quantity            REAL    NOT NULL DEFAULT 0,
            rate                REAL    NOT NULL DEFAULT 0,
            taxable_amount      REAL    NOT NULL DEFAULT 0,
            cgst                REAL    NOT NULL DEFAULT 0,
            sgst                REAL    NOT NULL DEFAULT 0,
            igst                REAL    NOT NULL DEFAULT 0,
            total_amount        REAL    NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON invoice_items(invoice_id);

        CREATE TABLE IF NOT EXISTS commodity_prices (
            id                INTEGER PRIMARY KEY AUTOINCREMENT,
            commodity         TEXT NOT NULL UNIQUE,
            current_price     REAL NOT NULL DEFAULT 0,
            previous_price    REAL NOT NULL DEFAULT 0,
            trend_direction   TEXT DEFAULT 'stable',
            change_percentage REAL DEFAULT 0,
            last_updated      DATETIME DEFAULT CURRENT_TIMESTAMP,
            created_at        DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS commodity_price_history (
            id        INTEGER PRIMARY KEY AUTOINCREMENT,
            commodity TEXT NOT NULL,
            price     REAL NOT NULL,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_cph_commodity_ts ON commodity_price_history(commodity, timestamp);
        CREATE INDEX IF NOT EXISTS idx_cph_timestamp    ON commodity_price_history(timestamp);
    `);

    // ── Seed commodity prices if the table is empty ──────────────────────────
    const count = rawDb.prepare('SELECT COUNT(*) AS n FROM commodity_prices').get();
    if (count.n === 0) {
        rawDb.prepare(`
            INSERT OR IGNORE INTO commodity_prices (commodity, current_price, previous_price, trend_direction, change_percentage)
            VALUES (?, ?, ?, 'stable', 0)
        `).run('Pyrolysis Oil', 500, 500);
        rawDb.prepare(`
            INSERT OR IGNORE INTO commodity_prices (commodity, current_price, previous_price, trend_direction, change_percentage)
            VALUES (?, ?, ?, 'stable', 0)
        `).run('Carbon Black', 350, 350);
        rawDb.prepare(`
            INSERT OR IGNORE INTO commodity_prices (commodity, current_price, previous_price, trend_direction, change_percentage)
            VALUES (?, ?, ?, 'stable', 0)
        `).run('Gas', 200, 200);
        rawDb.prepare(`
            INSERT OR IGNORE INTO commodity_prices (commodity, current_price, previous_price, trend_direction, change_percentage)
            VALUES (?, ?, ?, 'stable', 0)
        `).run('Steel', 180, 180);
        console.log('✅ Seeded commodity_prices with base prices');
    }

    // ── Migrate and normalize users table schema & roles ──────────────────
    try {
        const userTableSql = rawDb.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").get();
        if (userTableSql && userTableSql.sql && (!userTableSql.sql.includes('Production Employee') || !userTableSql.sql.includes('Accountant'))) {
            rawDb.exec('PRAGMA foreign_keys=OFF;');
            rawDb.exec(`
                CREATE TABLE users_migrated (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    email TEXT UNIQUE NOT NULL,
                    password TEXT NOT NULL,
                    role TEXT DEFAULT 'Buyer' CHECK (role IN ('Admin', 'Production Employee', 'Accountant', 'Buyer', 'Employee', 'Worker', 'Customer')),
                    is_active INTEGER DEFAULT 1,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
                );
                INSERT INTO users_migrated (id, name, email, password, role, is_active, created_at, updated_at)
                SELECT id, name, email, password,
                  CASE 
                    WHEN role = 'Worker' OR role = 'Employee' THEN 'Production Employee'
                    WHEN role = 'Customer' THEN 'Buyer'
                    ELSE role
                  END,
                  COALESCE(is_active, 1),
                  created_at, updated_at
                FROM users;
                DROP TABLE users;
                ALTER TABLE users_migrated RENAME TO users;
                PRAGMA foreign_keys=ON;
            `);
            console.log('✅ Migrated users table schema for 4 plant RBAC roles');
        } else {
            rawDb.prepare("UPDATE users SET role = 'Production Employee' WHERE role = 'Employee' OR role = 'Worker'").run();
            rawDb.prepare("UPDATE users SET role = 'Buyer' WHERE role = 'Customer'").run();
        }

        // Ensure is_active column exists
        const userColumns = rawDb.prepare("PRAGMA table_info(users)").all();
        const hasIsActive = userColumns.some(c => c.name === 'is_active');
        if (!hasIsActive) {
            rawDb.prepare("ALTER TABLE users ADD COLUMN is_active INTEGER DEFAULT 1").run();
            console.log('✅ Added is_active column to users table');
        }

        // Phase 1 security schema again, in case the users table was rebuilt above.
        runtime.ensureSqliteSecuritySchema(rawDb);

        // Demo accounts: only with SEED_DEMO_USERS=true, never in production.
        // Existing accounts are never reactivated or given a different role
        // (previously every restart did both, undoing any deactivation).
        runtime.seedDemoUsersSqlite(rawDb);



        // Sync authoritative Harit Mangal Industries firm settings
        const companySetting = rawDb.prepare("SELECT setting_value FROM settings WHERE setting_key = 'COMPANY_NAME'").get();
        if (!companySetting || companySetting.setting_value.includes('PyroTech')) {
            rawDb.prepare("INSERT OR REPLACE INTO settings (setting_key, setting_value) VALUES ('COMPANY_NAME', 'Harit Mangal Industries')").run();
            rawDb.prepare("INSERT OR REPLACE INTO settings (setting_key, setting_value) VALUES ('COMPANY_ADDRESS', 'Antri, Gwalior, Madhya Pradesh - 474006, India')").run();
            rawDb.prepare("INSERT OR REPLACE INTO settings (setting_key, setting_value) VALUES ('COMPANY_PHONE', '9926308444')").run();
            rawDb.prepare("INSERT OR REPLACE INTO settings (setting_key, setting_value) VALUES ('COMPANY_GST', '23AAACH7400M1ZZ')").run();
            console.log('✅ Synchronized Harit Mangal Industries firm settings in database');
        }

        // Migrate bookings table for separate payment and order lifecycle
        const bookingTableSql = rawDb.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='bookings'").get();
        if (bookingTableSql && bookingTableSql.sql && (!bookingTableSql.sql.includes('order_ref') || bookingTableSql.sql.includes("CHECK (status IN ('Pending', 'Confirmed', 'Dispatched'"))) {
            rawDb.exec('PRAGMA foreign_keys=OFF;');
            rawDb.exec(`
              CREATE TABLE bookings_migrated (
                  id INTEGER PRIMARY KEY AUTOINCREMENT,
                  order_ref TEXT UNIQUE,
                  user_id INTEGER NOT NULL,
                  product_type TEXT NOT NULL,
                  quantity REAL NOT NULL,
                  unit_price REAL NOT NULL DEFAULT 0,
                  taxable_amount REAL NOT NULL DEFAULT 0,
                  tax_amount REAL NOT NULL DEFAULT 0,
                  grand_total REAL NOT NULL DEFAULT 0,
                  payment_status TEXT NOT NULL DEFAULT 'Pending',
                  payment_method TEXT,
                  payment_reference TEXT,
                  payment_amount REAL DEFAULT 0,
                  payment_date DATETIME,
                  payment_verified_at DATETIME,
                  payment_verified_by INTEGER,
                  status TEXT NOT NULL DEFAULT 'Pending Payment',
                  invoice_id INTEGER,
                  invoice_number TEXT,
                  rejection_reason TEXT,
                  delivery_address TEXT,
                  notes TEXT,
                  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                  FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE SET NULL
              );

              INSERT INTO bookings_migrated (
                  id, order_ref, user_id, product_type, quantity, unit_price, taxable_amount, tax_amount, grand_total,
                  payment_status, payment_method, payment_reference, payment_amount, payment_date,
                  status, invoice_id, invoice_number, created_at, updated_at
              )
              SELECT 
                  id, 
                  '#BK-' || substr('0000' || id, -4, 4),
                  user_id, 
                  product_type, 
                  quantity, 
                  CASE WHEN quantity > 0 THEN total_price / quantity ELSE total_price END,
                  total_price,
                  ROUND(total_price * 0.18, 2),
                  ROUND(total_price * 1.18, 2),
                  CASE WHEN status IN ('Confirmed', 'Dispatched', 'Completed') THEN 'Paid' ELSE 'Pending' END,
                  'Bank Transfer / NEFT',
                  NULL,
                  ROUND(total_price * 1.18, 2),
                  created_at,
                  CASE 
                    WHEN status = 'Pending' THEN 'Pending Payment'
                    WHEN status = 'Confirmed' THEN 'Accepted'
                    WHEN status = 'Dispatched' THEN 'Shipped'
                    ELSE status
                  END,
                  NULL,
                  NULL,
                  created_at,
                  updated_at
              FROM bookings;

              DROP TABLE bookings;
              ALTER TABLE bookings_migrated RENAME TO bookings;
              CREATE INDEX IF NOT EXISTS idx_bookings_user ON bookings(user_id);
              CREATE INDEX IF NOT EXISTS idx_bookings_status ON bookings(status);
              CREATE INDEX IF NOT EXISTS idx_bookings_ref ON bookings(order_ref);
              PRAGMA foreign_keys=ON;
            `);
            console.log('✅ Migrated bookings table schema with separate payment & order lifecycle');
        }

        // The rebuild above drops shipment columns that config/db.js adds before it
        // runs, so on a fresh SQLite database shipping failed with
        // "no such column: stock_deducted". Re-add them (matches schema.pg.sql).
        const bookingColsAfter = rawDb.prepare("PRAGMA table_info(bookings)").all();
        if (bookingColsAfter.length && !bookingColsAfter.some(c => c.name === 'stock_deducted')) {
            rawDb.prepare("ALTER TABLE bookings ADD COLUMN stock_deducted INTEGER DEFAULT 0").run();
        }
        if (bookingColsAfter.length && !bookingColsAfter.some(c => c.name === 'shipped_at')) {
            rawDb.prepare("ALTER TABLE bookings ADD COLUMN shipped_at DATETIME").run();
        }

        // Phase 3 columns/tables (billing details, refunds, invoice numbering,
        // order history). Must run after the rebuild above.
        require('./config/sqliteSchema').ensureSqliteBusinessSchema(rawDb);
        // Ensure invoices table has booking_id and order_ref
        const invCols = rawDb.prepare("PRAGMA table_info(invoices)").all();
        if (!invCols.some(c => c.name === 'booking_id')) {
            rawDb.prepare("ALTER TABLE invoices ADD COLUMN booking_id INTEGER").run();
        }
        if (!invCols.some(c => c.name === 'order_ref')) {
            rawDb.prepare("ALTER TABLE invoices ADD COLUMN order_ref TEXT").run();
        }
    } catch (err) {
        console.warn('User/Booking role migration note:', err.message);
    }

    console.log('✅ SQLite schema migration complete');
}




// ✅ EXPORT APP FOR SERVERLESS / VERCEL & TESTS
module.exports = app;

const PORT = process.env.PORT || 5000;
let server;

// ✅ Local standalone execution vs Serverless execution
if (require.main === module) {
    try {
        ensureSchema();
        db.testConnection().then(() => {
            marketTrendService.start(60000); // Update prices every 60 seconds
            server = app.listen(PORT, () => {
                console.log(`🚀 Server running on port ${PORT}`);
            });
        }).catch((err) => {
            console.error('❌ DB connection test failed:', err);
            process.exit(1);
        });
    } catch (err) {
        console.error('❌ Schema migration failed:', err);
        process.exit(1);
    }
} else {
    // When imported in a serverless environment (e.g. Vercel)
    try {
        ensureSchema();
    } catch (err) {
        console.warn('Serverless schema check note:', err.message);
    }
}

// ✅ GRACEFUL SHUTDOWN
process.on('SIGTERM', () => {
    console.log('📌 SIGTERM received, shutting down gracefully...');
    marketTrendService.stop();
    if (server) {
        server.close(() => {
            db.closePool();
            console.log('✅ Server closed');
            process.exit(0);
        });
    }
});

process.on('SIGINT', () => {
    console.log('📌 SIGINT received, shutting down gracefully...');
    marketTrendService.stop();
    if (server) {
        server.close(() => {
            db.closePool();
            console.log('✅ Server closed');
            process.exit(0);
        });
    }
});