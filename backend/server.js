const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const fs = require('fs');
const path = require('path');
const db = require('./config/db');
const runtime = require('./config/runtime');
const { securityHeaders } = require('./middleware/securityHeaders');
const { inputGuard } = require('./middleware/inputGuard');
const { createFastApiProxy } = require('./middleware/fastapiProxy');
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

// ✅ ROUTES MIGRATED TO FASTAPI (Phase 5): forwarded unchanged to the Python
// service (FASTAPI_URL, default http://127.0.0.1:8000) before body parsing.
// See docs/FASTAPI_MIGRATION.md.
app.use(createFastApiProxy());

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
// /api/customers is served by FastAPI (backend_py/app/routers/customers.py).
app.use('/api/invoices', require('./routes/invoiceRoutes'));
app.use('/api/analytics', require('./routes/analyticsRoutes'));
app.use('/api/reports', require('./routes/reportRoutes'));
app.use('/api/users', require('./routes/userRoutes'));

// ✅ HEALTH CHECK

app.get('/api/health', (req, res) => res.json({ status: 'OK', routes: 'ACTIVE', db: 'PostgreSQL' }));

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


// Schema is managed in PostgreSQL only: schema.pg.sql for a new database and
// the numbered scripts in migrations/ for existing ones (applied before deploy).




// ✅ EXPORT APP FOR SERVERLESS / VERCEL & TESTS
module.exports = app;

const PORT = process.env.PORT || 5000;
let server;

// ✅ Local standalone execution vs Serverless execution
if (require.main === module) {
    db.testConnection()
        .then(() => runtime.seedDemoUsers(db)) // only with SEED_DEMO_USERS=true, never in production
        .then(() => {
            marketTrendService.start(60000); // Update prices every 60 seconds
            server = app.listen(PORT, () => {
                console.log(`🚀 Server running on port ${PORT}`);
            });
        })
        .catch((err) => {
            console.error('❌ Database startup check failed:', err);
            process.exit(1);
        });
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