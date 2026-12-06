'use strict';

// Tests that sign their own tokens must use the same JWT_SECRET as the server
// under test. Set it in backend/.env (or the shell) for both processes.
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const secret = (process.env.JWT_SECRET || '').trim();
if (!secret) {
  console.error('JWT_SECRET is not set. Put the same value the server uses in backend/.env before running these tests.');
  process.exit(1);
}

module.exports = secret;
