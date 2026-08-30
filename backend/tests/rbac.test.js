'use strict';

const http = require('http');
const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'supersecretjwtkey_pyrolysis_erp_2026';

const request = (path, method = 'GET', body = null, token = null) => {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: 'localhost',
      port: 5000,
      path,
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { 'Authorization': 'Bearer ' + token } : {}),
        ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {})
      }
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        let parsed;
        try { parsed = JSON.parse(data); } catch(e) { parsed = data; }
        resolve({ status: res.statusCode, data: parsed });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
};

async function runRbacAuditTests() {
  console.log('🚀 Starting Comprehensive RBAC Audit for 4 Plant Roles...\n');
  require('../server');
  await new Promise(r => setTimeout(r, 1200));

  const results = [];
  const check = (desc, cond) => results.push([desc, !!cond]);

  // Log in to obtain real, authoritative tokens for all 4 roles
  const adminLogin = await request('/api/auth/login', 'POST', { email: 'admin@pyrolysis.com', password: 'admin123' });
  const prodLogin = await request('/api/auth/login', 'POST', { email: 'employee@pyrolysis.com', password: 'employee123' });
  const accLogin = await request('/api/auth/login', 'POST', { email: 'accountant@pyrolysis.com', password: 'accountant123' });
  const buyerLogin = await request('/api/auth/login', 'POST', { email: 'buyer@pyrolysis.com', password: 'buyer123' });

  const adminToken = adminLogin.data.token;
  const prodEmpToken = prodLogin.data.token;
  const accountantToken = accLogin.data.token;
  const buyerToken = buyerLogin.data.token;
  const otherBuyerToken = jwt.sign({ id: 99999, role: 'Buyer' }, JWT_SECRET, { expiresIn: '1h' });

  const legacyWorkerToken = jwt.sign({ id: prodLogin.data.user.id, role: 'Worker' }, JWT_SECRET, { expiresIn: '1h' });
  const legacyCustomerToken = jwt.sign({ id: buyerLogin.data.user.id, role: 'Customer' }, JWT_SECRET, { expiresIn: '1h' });

  // ── 1. UNAUTHENTICATED PROTECTION (Must return 401) ──
  const unauthEndpoints = [
    ['GET', '/api/auth/me'],
    ['GET', '/api/users'],
    ['GET', '/api/dashboard/stats'],
    ['GET', '/api/dashboard/production-kpis'],
    ['GET', '/api/dashboard/search'],
    ['GET', '/api/inventory'],
    ['GET', '/api/inventory/summary'],
    ['GET', '/api/batches'],
    ['GET', '/api/suppliers'],
    ['GET', '/api/customers'],
    ['GET', '/api/sales'],
    ['GET', '/api/expenses'],
    ['GET', '/api/invoices'],
    ['GET', '/api/reports/daily-production'],
    ['GET', '/api/reports/monthly-profit'],
    ['GET', '/api/reports/gst-sales'],
    ['GET', '/api/analytics/profit'],
    ['GET', '/api/settings'],
    ['GET', '/api/rates'],
    ['POST', '/api/bookings'],
    ['GET', '/api/bookings/my'],
    ['GET', '/api/bookings/all'],
    ['POST', '/api/market-trends/valuation/calculate']
  ];

  for (const [m, p] of unauthEndpoints) {
    const res = await request(p, m, null, null);
    check(`Unauth -> ${m} ${p} (401)`, res.status === 401);
  }

  // ── 2. BUYER ROLE PERMISSIONS & DATA ISOLATION ──
  const buyerMe = await request('/api/auth/me', 'GET', null, buyerToken);
  check('Buyer -> GET /api/auth/me (200, role: Buyer)', buyerMe.status === 200 && buyerMe.data.user.role === 'Buyer');
  const buyerRates = await request('/api/rates', 'GET', null, buyerToken);
  check('Buyer -> GET /api/rates (200)', buyerRates.status === 200);
  const buyerBookCreate = await request('/api/bookings', 'POST', { product_type: 'Oil', quantity: 100 }, buyerToken);
  check('Buyer -> POST /api/bookings (201)', buyerBookCreate.status === 201);
  const buyerBookings = await request('/api/bookings/my', 'GET', null, buyerToken);
  check('Buyer -> GET /api/bookings/my (200)', buyerBookings.status === 200);
  const buyerTrends = await request('/api/market-trends/commodities', 'GET', null, buyerToken);
  check('Buyer -> GET /api/market-trends/commodities (200)', buyerTrends.status === 200);

  // Buyer Data Isolation: another buyer with id 99999 cannot see buyer's data
  const otherBuyerBookings = await request('/api/bookings/my', 'GET', null, otherBuyerToken);
  check('Buyer Data Isolation -> other buyer cannot see another buyer bookings', otherBuyerBookings.status === 200 && Array.isArray(otherBuyerBookings.data.data) && otherBuyerBookings.data.data.length === 0);

  // Buyer Forbidden on all internal ERP routes:
  const buyerBlocked = [
    ['GET', '/api/users'],
    ['GET', '/api/dashboard/stats'],
    ['GET', '/api/dashboard/production-kpis'],
    ['GET', '/api/inventory'],
    ['GET', '/api/batches'],
    ['GET', '/api/suppliers'],
    ['GET', '/api/customers'],
    ['GET', '/api/sales'],
    ['GET', '/api/expenses'],
    ['GET', '/api/invoices'],
    ['GET', '/api/analytics/profit'],
    ['GET', '/api/reports/daily-production'],
    ['GET', '/api/reports/monthly-profit'],
    ['GET', '/api/reports/gst-sales'],
    ['GET', '/api/settings'],
    ['POST', '/api/rates'],
    ['GET', '/api/bookings/all'],
    ['PATCH', '/api/bookings/1/status'],
    ['POST', '/api/market-trends/valuation/calculate']
  ];

  for (const [m, p] of buyerBlocked) {
    const res = await request(p, m, m === 'POST' ? {} : null, buyerToken);
    check(`Buyer Forbidden -> ${m} ${p} (Blocked 403)`, res.status === 403);
  }

  // ── 3. PRODUCTION EMPLOYEE ROLE (Plant-Floor Operational Only) ──
  const prodMe = await request('/api/auth/me', 'GET', null, prodEmpToken);
  check('Production Employee -> GET /api/auth/me (200, role: Production Employee)', prodMe.status === 200 && prodMe.data.user.role === 'Production Employee');
  const prodKpis = await request('/api/dashboard/production-kpis', 'GET', null, prodEmpToken);
  check('Production Employee -> GET /api/dashboard/production-kpis (200)', prodKpis.status === 200);
  const prodBatches = await request('/api/batches', 'GET', null, prodEmpToken);
  check('Production Employee -> GET /api/batches (200)', prodBatches.status === 200);
  const prodInv = await request('/api/inventory', 'GET', null, prodEmpToken);
  check('Production Employee -> GET /api/inventory (200)', prodInv.status === 200);
  const prodDailyRep = await request('/api/reports/daily-production', 'GET', null, prodEmpToken);
  check('Production Employee -> GET /api/reports/daily-production (200)', prodDailyRep.status === 200);

  // Operational Tyre / Product Sales Dispatch (Allow GET, POST, PUT operational entries without financial data)
  const prodSalesGet = await request('/api/sales', 'GET', null, prodEmpToken);
  check('Production Employee -> GET /api/sales (200, operational)', prodSalesGet.status === 200 && Array.isArray(prodSalesGet.data.data));
  const hasNoPrice = prodSalesGet.data.data.length === 0 || prodSalesGet.data.data.every(s => s.price_per_unit === undefined);
  check('Production Employee -> Sales records omit price_per_unit', hasNoPrice);

  const prodSaleCreate = await request('/api/sales', 'POST', {
    product_type: 'Steel',
    quantity: 150,
    buyer: 'Operational Steel Yard',
    date: '2026-08-30'
  }, prodEmpToken);
  check('Production Employee -> POST /api/sales (201 operational entry)', prodSaleCreate.status === 201 && prodSaleCreate.data.data && prodSaleCreate.data.data.quantity === 150 && prodSaleCreate.data.data.price_per_unit === undefined);
  const createdSaleId = prodSaleCreate.data.data ? prodSaleCreate.data.data.id : null;

  if (createdSaleId) {
    const prodSaleUpdate = await request(`/api/sales/${createdSaleId}`, 'PUT', {
      quantity: 180,
      buyer: 'Updated Steel Yard'
    }, prodEmpToken);
    check('Production Employee -> PUT /api/sales/:id (200 operational update)', prodSaleUpdate.status === 200 && prodSaleUpdate.data.data.quantity === 180 && prodSaleUpdate.data.data.price_per_unit === undefined);
  }

  // Production Employee STRICTLY BLOCKED from financial/commercial routes & deletions:
  const prodBlocked = [
    ['GET', '/api/dashboard/stats'],
    ['GET', '/api/users'],
    ['POST', '/api/users'],
    ['GET', '/api/customers'],
    ['POST', '/api/customers'],
    ['GET', '/api/suppliers'],
    ['POST', '/api/suppliers'],
    ['GET', '/api/expenses'],
    ['POST', '/api/expenses'],
    ['GET', '/api/invoices'],
    ['POST', '/api/invoices'],
    ['GET', '/api/analytics/profit'],
    ['GET', '/api/reports/monthly-profit'],
    ['GET', '/api/reports/gst-sales'],
    ['GET', '/api/settings'],
    ['GET', '/api/rates'],
    ['GET', '/api/bookings/all'],
    ['POST', '/api/market-trends/valuation/calculate'],
    ['DELETE', '/api/batches/999'],
    ['DELETE', '/api/inventory/999'],
    ['DELETE', '/api/sales/999']
  ];

  for (const [m, p] of prodBlocked) {
    const res = await request(p, m, m === 'POST' ? {} : null, prodEmpToken);
    check(`Production Employee Forbidden -> ${m} ${p} (Blocked 403)`, res.status === 403);
  }

  // ── 4. ACCOUNTANT ROLE (Financial & Accounting Data Entry) ──
  const accMe = await request('/api/auth/me', 'GET', null, accountantToken);
  check('Accountant -> GET /api/auth/me (200, role: Accountant)', accMe.status === 200 && accMe.data.user.role === 'Accountant');
  const accDash = await request('/api/dashboard/stats', 'GET', null, accountantToken);
  check('Accountant -> GET /api/dashboard/stats (200)', accDash.status === 200);
  const accCust = await request('/api/customers', 'GET', null, accountantToken);
  check('Accountant -> GET /api/customers (200)', accCust.status === 200);
  const accSupp = await request('/api/suppliers', 'GET', null, accountantToken);
  check('Accountant -> GET /api/suppliers (200)', accSupp.status === 200);
  const accSales = await request('/api/sales', 'GET', null, accountantToken);
  check('Accountant -> GET /api/sales (200, with prices)', accSales.status === 200 && Array.isArray(accSales.data.data) && (accSales.data.data.length === 0 || accSales.data.data[0].price_per_unit !== undefined));
  const accExp = await request('/api/expenses', 'GET', null, accountantToken);
  check('Accountant -> GET /api/expenses (200)', accExp.status === 200);
  const accInv = await request('/api/invoices', 'GET', null, accountantToken);
  check('Accountant -> GET /api/invoices (200)', accInv.status === 200);
  const accProfit = await request('/api/analytics/profit', 'GET', null, accountantToken);
  check('Accountant -> GET /api/analytics/profit (200)', accProfit.status === 200);
  const accMonthly = await request('/api/reports/monthly-profit', 'GET', null, accountantToken);
  check('Accountant -> GET /api/reports/monthly-profit (200)', accMonthly.status === 200);
  const accGst = await request('/api/reports/gst-sales', 'GET', null, accountantToken);
  check('Accountant -> GET /api/reports/gst-sales (200)', accGst.status === 200);
  const accSettingsView = await request('/api/settings', 'GET', null, accountantToken);
  check('Accountant -> GET /api/settings (200)', accSettingsView.status === 200);
  const accBookingsAll = await request('/api/bookings/all', 'GET', null, accountantToken);
  check('Accountant -> GET /api/bookings/all (200)', accBookingsAll.status === 200);
  const accValuation = await request('/api/market-trends/valuation/calculate', 'POST', { inventory: { oil: 1000, carbon: 500, steel: 200 } }, accountantToken);
  check('Accountant -> POST /api/market-trends/valuation/calculate (200)', accValuation.status === 200);

  // Accountant Blocked from User Management, Deletions, Production Batching, Settings modification:
  const accBlocked = [
    ['GET', '/api/users'],
    ['POST', '/api/users'],
    ['GET', '/api/batches'],
    ['POST', '/api/batches'],
    ['DELETE', '/api/batches/999'],
    ['DELETE', '/api/inventory/999'],
    ['DELETE', '/api/customers/999'],
    ['DELETE', '/api/suppliers/999'],
    ['DELETE', '/api/sales/999'],
    ['DELETE', '/api/expenses/999'],
    ['DELETE', '/api/invoices/999'],
    ['POST', '/api/settings/limits'],
    ['POST', '/api/settings/prices'],
    ['POST', '/api/rates']
  ];

  for (const [m, p] of accBlocked) {
    const res = await request(p, m, m === 'POST' ? {} : null, accountantToken);
    check(`Accountant Forbidden -> ${m} ${p} (Blocked 403)`, res.status === 403);
  }

  // ── 5. ADMIN ROLE (Full System Access) ──
  const adminMe = await request('/api/auth/me', 'GET', null, adminToken);
  check('Admin -> GET /api/auth/me (200, role: Admin)', adminMe.status === 200 && adminMe.data.user.role === 'Admin');
  const adminUsers = await request('/api/users', 'GET', null, adminToken);
  check('Admin -> GET /api/users (200)', adminUsers.status === 200 && Array.isArray(adminUsers.data.users));
  const adminDash = await request('/api/dashboard/stats', 'GET', null, adminToken);
  check('Admin -> GET /api/dashboard/stats (200)', adminDash.status === 200);
  const adminRates = await request('/api/rates', 'POST', { product_type: 'Oil', unit_price: 0.95 }, adminToken);
  check('Admin -> POST /api/rates (200)', adminRates.status === 200);
  const adminLimits = await request('/api/settings/limits', 'POST', { tyre: 2000, oil: 500, carbon: 500 }, adminToken);
  check('Admin -> POST /api/settings/limits (200)', adminLimits.status === 200);
  const adminBookingsAll = await request('/api/bookings/all', 'GET', null, adminToken);
  check('Admin -> GET /api/bookings/all (200)', adminBookingsAll.status === 200);

  // ── 6. PUBLIC REGISTRATION SAFETY ──
  const pubRegEmail = `test_buyer_${Date.now()}@example.com`;
  const pubReg = await request('/api/auth/register', 'POST', {
    name: 'Auto Test Buyer',
    email: pubRegEmail,
    password: 'password123',
    role: 'Admin' // Maliciously requested Admin role
  });
  check('Public Register -> Forces Buyer role (role = Buyer)', pubReg.status === 201 && pubReg.data.user && pubReg.data.user.role === 'Buyer');

  // ── 7. LEGACY ROLE NORMALIZATION ──
  const legacyWorker = await request('/api/auth/me', 'GET', null, legacyWorkerToken);
  check('Legacy Worker -> Normalized to Production Employee', legacyWorker.status === 200 && legacyWorker.data.user.role === 'Production Employee');

  const legacyCustomer = await request('/api/auth/me', 'GET', null, legacyCustomerToken);
  check('Legacy Customer -> Normalized to Buyer', legacyCustomer.status === 200 && legacyCustomer.data.user.role === 'Buyer');

  console.log('📊 RBAC AUDIT RESULTS:');
  let allPass = true;
  let passedCount = 0;
  for (const [name, pass] of results) {
    if (pass) passedCount++;
    console.log((pass ? '✅ PASS' : '❌ FAIL') + ': ' + name);
    if (!pass) allPass = false;
  }

  console.log(`\nAudit Summary: ${passedCount}/${results.length} checks passed.`);
  process.exit(allPass ? 0 : 1);
}

runRbacAuditTests().catch(err => {
  console.error('RBAC Audit Test Error:', err);
  process.exit(1);
});
