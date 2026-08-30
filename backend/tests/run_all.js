'use strict';

/**
 * run_all.js — Master Test Runner for Pyrolysis ERP
 * ─────────────────────────────────────────────────────────────────────────────
 * Executes:
 * 1. PDFMake GST Tax Invoice Tests (pdf.test.js)
 * 2. RBAC & Security Permission Tests (rbac.test.js)
 * 3. System Functional API & Calculations Tests (system.test.js)
 */

const { fork } = require('child_process');
const path = require('path');

const testSuites = [
  { name: 'PDFMake Invoice Generation', file: path.join(__dirname, 'pdf.test.js') },
  { name: 'RBAC & Authorization Security', file: path.join(__dirname, 'rbac.test.js') },
  { name: 'Admin User Management & Lifecycle', file: path.join(__dirname, 'users.test.js') },
  { name: 'Core System APIs & Calculations', file: path.join(__dirname, 'system.test.js') }
];


async function runSuite(suite) {
  return new Promise((resolve) => {
    console.log(`\n===============================================================`);
    console.log(`▶ RUNNING SUITE: ${suite.name}`);
    console.log(`===============================================================`);

    const child = fork(suite.file, [], { stdio: 'inherit' });
    child.on('exit', (code) => {
      resolve({ name: suite.name, passed: code === 0 });
    });
  });
}

async function main() {
  console.log('🧪 Starting Pyrolysis ERP Test Runner...');
  const results = [];

  for (const suite of testSuites) {
    const res = await runSuite(suite);
    results.push(res);
  }

  console.log(`\n===============================================================`);
  console.log(`📊 FINAL TEST RUN SUMMARY`);
  console.log(`===============================================================`);

  let allPassed = true;
  for (const r of results) {
    console.log(`${r.passed ? '✅ PASS' : '❌ FAIL'}: ${r.name}`);
    if (!r.passed) allPassed = false;
  }

  if (allPassed) {
    console.log(`\n🎉 ALL TEST SUITES PASSED SUCCESSFULLY!\n`);
    process.exit(0);
  } else {
    console.error(`\n⚠️ SOME TEST SUITES FAILED!\n`);
    process.exit(1);
  }
}

main().catch(err => {
  console.error('Test runner execution error:', err);
  process.exit(1);
});
