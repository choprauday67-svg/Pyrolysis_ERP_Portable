'use strict';

const http = require('http');

async function testBackend() {
  console.log('🚀 Starting Comprehensive Backend Verification Tests...\n');
  require('../server'); // start server
  
  await new Promise(r => setTimeout(r, 1200));
  
  const jwt = require('jsonwebtoken');
  const JWT_SECRET = process.env.JWT_SECRET || 'supersecretjwtkey_pyrolysis_erp_2026';
  const token = jwt.sign({ id: 1, role: 'Admin' }, JWT_SECRET, { expiresIn: '1h' });
  
  const request = (path, method = 'GET', body = null, tok = token) => {
    return new Promise((resolve, reject) => {
      const payload = body ? JSON.stringify(body) : null;
      const req = http.request({
        hostname: 'localhost',
        port: process.env.PORT || 5000,
        path,
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(tok ? { 'Authorization': 'Bearer ' + tok } : {}),
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {})
        }
      }, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => {
          let parsed;
          try { parsed = JSON.parse(data); } catch(e) { parsed = data; }
          resolve({ status: res.statusCode, data: parsed, headers: res.headers });
        });
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  };

  const results = [];

  // 1. Health check
  const health = await request('/api/health');
  results.push(['GET /api/health', health.status === 200]);

  // 2. Auth Login
  const login = await request('/api/auth/login', 'POST', { email: 'admin@pyrolysis.com', password: 'admin123' }, null);
  results.push(['POST /api/auth/login', login.status === 200 && !!login.data.token]);

  // 3. Auth Me
  const me = await request('/api/auth/me');
  results.push(['GET /api/auth/me', me.status === 200 && me.data.user && me.data.user.role === 'Admin']);

  // 4. Rates GET and POST
  const ratesGet = await request('/api/rates');
  results.push(['GET /api/rates', ratesGet.status === 200 && ratesGet.data.success]);
  const ratesPost = await request('/api/rates', 'POST', { product_type: 'Oil', unit_price: 0.92 });
  results.push(['POST /api/rates (UPSERT fix)', ratesPost.status === 200 && ratesPost.data.success]);

  // 5. Suppliers Auth Protection Check
  const unauthSuppliers = await request('/api/suppliers', 'GET', null, null);
  results.push(['GET /api/suppliers (unauthenticated blocked with 401)', unauthSuppliers.status === 401]);
  const authSuppliers = await request('/api/suppliers');
  results.push(['GET /api/suppliers (authenticated success with 200)', authSuppliers.status === 200 && authSuppliers.data.success]);

  // 6. Settings
  const settings = await request('/api/settings');
  results.push(['GET /api/settings', settings.status === 200 && settings.data.success]);

  // 7. Dashboard Stats & KPIs
  const dashStats = await request('/api/dashboard/stats');
  results.push(['GET /api/dashboard/stats', dashStats.status === 200 && !!dashStats.data.summary]);
  const dashKpis = await request('/api/dashboard/production-kpis');
  results.push(['GET /api/dashboard/production-kpis', dashKpis.status === 200 && !!dashKpis.data.allTime]);

  // 8. Batches
  const batches = await request('/api/batches');
  results.push(['GET /api/batches', batches.status === 200 && batches.data.success]);

  // 9. Production alias route to batches
  const prodRoute = await request('/api/production');
  results.push(['GET /api/production (routed to batchRoutes)', prodRoute.status === 200 && prodRoute.data.success]);

  // 10. Inventory
  const inv = await request('/api/inventory');
  results.push(['GET /api/inventory', inv.status === 200 && inv.data.success]);

  // 11. Sales
  const sales = await request('/api/sales');
  results.push(['GET /api/sales', sales.status === 200 && sales.data.success]);

  // 12. Expenses
  const exp = await request('/api/expenses');
  results.push(['GET /api/expenses', exp.status === 200 && exp.data.success]);

  // 13. Customers
  const cust = await request('/api/customers');
  results.push(['GET /api/customers', cust.status === 200 && cust.data.success]);

  // 14. Invoices
  const invoices = await request('/api/invoices');
  results.push(['GET /api/invoices', invoices.status === 200 && invoices.data.success]);

  // 15. Analytics Profit
  const analytics = await request('/api/analytics/profit');
  results.push(['GET /api/analytics/profit', analytics.status === 200 && analytics.data.success]);

  // 16. Reports (Daily, Monthly, GST Sales)
  const repDaily = await request('/api/reports/daily-production');
  results.push(['GET /api/reports/daily-production', repDaily.status === 200 && repDaily.data.success]);
  const repMonthly = await request('/api/reports/monthly-profit');
  results.push(['GET /api/reports/monthly-profit', repMonthly.status === 200 && repMonthly.data.success]);
  const repGst = await request('/api/reports/gst-sales');
  results.push(['GET /api/reports/gst-sales', repGst.status === 200 && repGst.data.success]);

  // 17. Bookings (Create and Get)
  const custToken = jwt.sign({ id: 1, role: 'Buyer' }, JWT_SECRET, { expiresIn: '1h' });
  const bookCreate = await request('/api/bookings', 'POST', { product_type: 'Oil', quantity: 200 }, custToken);
  results.push(['POST /api/bookings (create booking with Rates.getRate)', bookCreate.status === 201 && bookCreate.data.success]);
  const bookGet = await request('/api/bookings/my', 'GET', null, custToken);
  results.push(['GET /api/bookings/my', bookGet.status === 200 && Array.isArray(bookGet.data.data)]);

  // 18. Market Trends
  const trends = await request('/api/market-trends/commodities');
  results.push(['GET /api/market-trends/commodities', trends.status === 200 && trends.data.success]);

  // 19. PDF Export Check
  const repPdf = await request('/api/reports/gst-sales/export/pdf');
  results.push(['GET /api/reports/gst-sales/export/pdf', repPdf.status === 200 && repPdf.headers['content-type'] === 'application/pdf']);

  console.log('📊 TEST RESULTS:');
  let allPass = true;
  for (const [name, pass] of results) {
    console.log((pass ? '✅ PASS' : '❌ FAIL') + ': ' + name);
    if (!pass) allPass = false;
  }

  if (allPass) {
    console.log('\n🎉 ALL ' + results.length + ' BACKEND TESTS PASSED SUCCESSFULLY!');
  } else {
    console.error('\n⚠️ SOME TESTS FAILED!');
  }
  process.exit(allPass ? 0 : 1);
}

testBackend().catch(err => { console.error('Test error:', err); process.exit(1); });
