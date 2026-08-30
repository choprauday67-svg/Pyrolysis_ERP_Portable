'use strict';

const http = require('http');
const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'supersecretjwtkey_pyrolysis_erp_2026';

const adminToken = jwt.sign({ id: 1, role: 'Admin' }, JWT_SECRET, { expiresIn: '1h' });
const prodEmpToken = jwt.sign({ id: 2, role: 'Production Employee' }, JWT_SECRET, { expiresIn: '1h' });
const accountantToken = jwt.sign({ id: 3, role: 'Accountant' }, JWT_SECRET, { expiresIn: '1h' });
const buyerToken = jwt.sign({ id: 4, role: 'Buyer' }, JWT_SECRET, { expiresIn: '1h' });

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

async function runUserManagementTests() {
  console.log('🚀 Starting User Management Module Verification Tests (4 Roles)...\n');
  require('../server');
  await new Promise(r => setTimeout(r, 1200));

  const results = [];
  const testSuffix = Date.now();

  // ── 1. NON-ADMIN ACCESS DENIAL ──
  const unauthGet = await request('/api/users', 'GET', null, null);
  results.push(['Unauthenticated -> GET /api/users (401)', unauthGet.status === 401]);

  const prodGet = await request('/api/users', 'GET', null, prodEmpToken);
  results.push(['Production Employee -> GET /api/users (Blocked 403)', prodGet.status === 403]);

  const accGet = await request('/api/users', 'GET', null, accountantToken);
  results.push(['Accountant -> GET /api/users (Blocked 403)', accGet.status === 403]);

  const buyerGet = await request('/api/users', 'GET', null, buyerToken);
  results.push(['Buyer -> GET /api/users (Blocked 403)', buyerGet.status === 403]);

  const empCreate = await request('/api/users', 'POST', { name: 'Hack', email: 'hack@test.com', password: 'password123' }, prodEmpToken);
  results.push(['Production Employee -> POST /api/users (Blocked 403)', empCreate.status === 403]);

  // ── 2. ADMIN CREATING ALL 4 ROLES ──
  const newProdEmail = `new_prod_${testSuffix}@example.com`;
  const newAccEmail = `new_acc_${testSuffix}@example.com`;
  const newBuyerEmail = `new_buyer_${testSuffix}@example.com`;
  const newAdminEmail = `new_admin_${testSuffix}@example.com`;

  const createProd = await request('/api/users', 'POST', {
    name: 'Plant Operator Two',
    email: newProdEmail,
    password: 'password123',
    role: 'Production Employee'
  }, adminToken);
  results.push(['Admin -> Create Production Employee account (201)', createProd.status === 201 && createProd.data.user.role === 'Production Employee']);
  const createdProdId = createProd.data.user ? createProd.data.user.id : null;

  const createAcc = await request('/api/users', 'POST', {
    name: 'Staff Accountant',
    email: newAccEmail,
    password: 'password123',
    role: 'Accountant'
  }, adminToken);
  results.push(['Admin -> Create Accountant account (201)', createAcc.status === 201 && createAcc.data.user.role === 'Accountant']);

  const createBuyer = await request('/api/users', 'POST', {
    name: 'New Commercial Buyer',
    email: newBuyerEmail,
    password: 'password123',
    role: 'Buyer'
  }, adminToken);
  results.push(['Admin -> Create Buyer account (201)', createBuyer.status === 201 && createBuyer.data.user.role === 'Buyer']);

  const createAdmin = await request('/api/users', 'POST', {
    name: 'Secondary Admin',
    email: newAdminEmail,
    password: 'password123',
    role: 'Admin'
  }, adminToken);
  results.push(['Admin -> Create Admin account (201)', createAdmin.status === 201 && createAdmin.data.user.role === 'Admin']);

  // ── 3. LOGIN USING NEWLY CREATED ACCOUNTS ──
  const loginProd = await request('/api/auth/login', 'POST', { email: newProdEmail, password: 'password123' });
  results.push(['Login using newly created Production Employee (200, token issued)', loginProd.status === 200 && loginProd.data.user.role === 'Production Employee']);

  const loginAcc = await request('/api/auth/login', 'POST', { email: newAccEmail, password: 'password123' });
  results.push(['Login using newly created Accountant (200, token issued)', loginAcc.status === 200 && loginAcc.data.user.role === 'Accountant']);

  const loginBuyer = await request('/api/auth/login', 'POST', { email: newBuyerEmail, password: 'password123' });
  results.push(['Login using newly created Buyer (200, token issued)', loginBuyer.status === 200 && loginBuyer.data.user.role === 'Buyer']);

  // ── 4. ROLE CHANGES ──
  const updateRole = await request(`/api/users/${createdProdId}`, 'PUT', {
    name: 'Promoted Accountant',
    role: 'Accountant'
  }, adminToken);
  results.push(['Admin -> Change user role from Production Employee to Accountant (200)', updateRole.status === 200 && updateRole.data.user.role === 'Accountant']);

  const loginPromoted = await request('/api/auth/login', 'POST', { email: newProdEmail, password: 'password123' });
  results.push(['Login after promotion (Role updated to Accountant in token)', loginPromoted.status === 200 && loginPromoted.data.user.role === 'Accountant']);

  // ── 5. ACTIVATE / DEACTIVATE ──
  const deactivate = await request(`/api/users/${createdProdId}/status`, 'PATCH', { is_active: false }, adminToken);
  results.push(['Admin -> Deactivate user account (200)', deactivate.status === 200 && deactivate.data.user.is_active === 0]);

  const loginDeactivated = await request('/api/auth/login', 'POST', { email: newProdEmail, password: 'password123' });
  results.push(['Login with deactivated account (Blocked 403)', loginDeactivated.status === 403 && loginDeactivated.data.message.includes('deactivated')]);

  const reactivate = await request(`/api/users/${createdProdId}/status`, 'PATCH', { is_active: true }, adminToken);
  results.push(['Admin -> Reactivate user account (200)', reactivate.status === 200 && reactivate.data.user.is_active === 1]);

  const loginReactivated = await request('/api/auth/login', 'POST', { email: newProdEmail, password: 'password123' });
  results.push(['Login with reactivated account (200 OK)', loginReactivated.status === 200]);

  // ── 6. SELF-ADMIN PROTECTION ──
  // Current admin id: 1
  const selfDemote = await request('/api/users/1', 'PUT', { role: 'Production Employee' }, adminToken);
  results.push(['Self-demotion prevention (Blocked 400)', selfDemote.status === 400 && selfDemote.data.message.includes('Cannot revoke your own Admin access')]);

  const selfDeactivate = await request('/api/users/1/status', 'PATCH', { is_active: false }, adminToken);
  results.push(['Self-deactivation prevention (Blocked 400)', selfDeactivate.status === 400 && selfDeactivate.data.message.includes('Cannot deactivate your own')]);

  const selfDelete = await request('/api/users/1', 'DELETE', null, adminToken);
  results.push(['Self-deletion prevention (Blocked 400)', selfDelete.status === 400 && selfDelete.data.message.includes('Cannot delete your own')]);

  console.log('\n📊 USER MANAGEMENT TEST RESULTS:');
  let allPass = true;
  for (const [name, pass] of results) {
    console.log((pass ? '✅ PASS' : '❌ FAIL') + ': ' + name);
    if (!pass) allPass = false;
  }

  process.exit(allPass ? 0 : 1);
}

runUserManagementTests().catch(err => {
  console.error('User management test error:', err);
  process.exit(1);
});
