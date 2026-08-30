'use strict';

const http = require('http');
const path = require('path');
const db = require('../config/db');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

async function fullDiagnosis() {
  console.log('====================================================');
  console.log('🔍 FULL END-TO-END DIAGNOSTIC REPORT');
  console.log('====================================================');

  // 1. Database file path
  const rawDb = db.getRawDb();
  const dbPath = path.resolve(__dirname, '..', 'pyrolysis_erp.db');
  console.log('5. SQLite Database File:', dbPath);

  // 2. User existence in SQLite
  const user = rawDb.prepare('SELECT id, name, email, password, role, is_active, created_at, updated_at FROM users WHERE email = ?').get('admin@pyrolysis.com');
  console.log('6. User record in database:', user ? { id: user.id, name: user.name, email: user.email, role: user.role, is_active: user.is_active } : 'NOT FOUND');

  if (!user) {
    console.error('❌ CRITICAL: admin@pyrolysis.com not found!');
    process.exit(1);
  }

  // 3. Status and role
  console.log('7. Account active:', user.is_active === 1, '| Role:', user.role);

  // 4. Direct bcryptjs verification
  const isMatch123 = await bcrypt.compare('admin123', user.password);
  console.log('8. bcryptjs.compare("admin123", stored_hash):', isMatch123);

  // 5. JWT Generation test
  const JWT_SECRET = process.env.JWT_SECRET || 'supersecretjwtkey_pyrolysis_erp_2026';
  const testToken = jwt.sign({ id: user.id, role: user.role }, JWT_SECRET, { expiresIn: '30d' });
  const decoded = jwt.verify(testToken, JWT_SECRET);
  console.log('9. JWT Generation & Verification:', decoded ? 'SUCCESS (id: ' + decoded.id + ', role: ' + decoded.role + ')' : 'FAILED');

  // 6. Test HTTP server request matching frontend axios call
  console.log('\n--- Testing HTTP POST to /api/auth/login ---');
  require('../server');
  await new Promise(r => setTimeout(r, 1200));

  const postData = JSON.stringify({ email: 'admin@pyrolysis.com', password: 'admin123' });
  
  const reqOptions = {
    hostname: 'localhost',
    port: 5000,
    path: '/api/auth/login',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/plain, */*',
      'Origin': 'http://localhost:5000',
      'Referer': 'http://localhost:5000/',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Content-Length': Buffer.byteLength(postData)
    }
  };

  const httpResult = await new Promise((resolve, reject) => {
    const req = http.request(reqOptions, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: JSON.parse(data)
      }));
    });
    req.on('error', reject);
    req.write(postData);
    req.end();
  });

  console.log('1. Target API URL: http://localhost:5000/api/auth/login');
  console.log('2. HTTP Status Code:', httpResult.status);
  console.log('3. Response Body:', httpResult.body);
  console.log('4. Backend received request:', httpResult.status === 200);
  console.log('10. Frontend expected fields vs returned:');
  console.log('    - token exists:', !!httpResult.body.token);
  console.log('    - user.id exists:', httpResult.body.user ? httpResult.body.user.id : undefined);
  console.log('    - user.name exists:', httpResult.body.user ? httpResult.body.user.name : undefined);
  console.log('    - user.role exists:', httpResult.body.user ? httpResult.body.user.role : undefined);

  console.log('\n====================================================');
  console.log('🎉 DIAGNOSTIC TEST RESULT: ' + (httpResult.status === 200 && isMatch123 ? 'ALL CHECKS PASSED' : 'FAILED'));
  console.log('====================================================');
  process.exit(0);
}

fullDiagnosis().catch(err => { console.error('Diagnosis Error:', err); process.exit(1); });
