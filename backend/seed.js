'use strict';

/**
 * seed.js — SQLite Seed Script for Pyrolysis ERP
 * ─────────────────────────────────────────────────────────────────────────────
 * Idempotently seeds base data (admin user, default settings, live rates,
 * commodity prices).
 */

require('./scripts/localOnlyGuard')('seed.js');
const bcrypt = require('bcryptjs');
const db = require('./config/db');

async function seed() {
  console.log('🌱 Starting execution of SQLite database seeding...');

  try {
    const rawDb = db.getRawDb();

    // 0. Ensure users table schema supports Employee and Buyer
    const userTableSql = rawDb.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").get();
    if (userTableSql && userTableSql.sql && !userTableSql.sql.includes('Employee')) {
      rawDb.exec('PRAGMA foreign_keys=OFF;');
      rawDb.exec(`
        CREATE TABLE users_migrated (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          email TEXT UNIQUE NOT NULL,
          password TEXT NOT NULL,
          role TEXT DEFAULT 'Buyer' CHECK (role IN ('Admin', 'Employee', 'Buyer', 'Worker', 'Customer')),
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        INSERT INTO users_migrated (id, name, email, password, role, created_at, updated_at)
        SELECT id, name, email, password,
          CASE 
            WHEN role = 'Worker' THEN 'Employee'
            WHEN role = 'Customer' THEN 'Buyer'
            ELSE role
          END,
          created_at, updated_at
        FROM users;
        DROP TABLE users;
        ALTER TABLE users_migrated RENAME TO users;
        PRAGMA foreign_keys=ON;
      `);
      console.log('✅ Migrated users schema for RBAC roles');
    }


    // 1. Role Accounts (Admin, Production Employee, Accountant, Buyer)
    const baseUsers = [
      ['Administrator', 'admin@pyrolysis.com', 'admin123', 'Admin'],
      ['Plant Operator', 'employee@pyrolysis.com', 'employee123', 'Production Employee'],
      ['Senior Accountant', 'accountant@pyrolysis.com', 'accountant123', 'Accountant'],
      ['Key Buyer', 'buyer@pyrolysis.com', 'buyer123', 'Buyer']
    ];

    for (const [name, email, pass, role] of baseUsers) {
      const [existing] = await db.execute('SELECT * FROM users WHERE email = ?', [email]);
      if (existing.length === 0) {
        const hashedPassword = await bcrypt.hash(pass, 10);
        await db.execute(
          'INSERT INTO users (name, email, password, role, is_active) VALUES (?, ?, ?, ?, 1)',
          [name, email, hashedPassword, role]
        );
        console.log(`✅ ${role} user created (${email} / ${pass})`);
      } else {
        await db.execute('UPDATE users SET role = ? WHERE email = ?', [role, email]);
      }
    }

    // Normalize any legacy user records
    rawDb.prepare("UPDATE users SET role = 'Production Employee' WHERE role = 'Employee' OR role = 'Worker'").run();
    rawDb.prepare("UPDATE users SET role = 'Buyer' WHERE role = 'Customer'").run();



    // 2. Default Settings
    const defaultSettings = [
      ['TYRE_LIMIT', '1000'],
      ['OIL_LIMIT', '500'],
      ['CARBON_LIMIT', '500'],
      ['OIL_PRICE', '45.00'],
      ['CARBON_PRICE', '35.00'],
      ['STEEL_PRICE', '30.00'],
      ['ENERGY_VALUE', '12.00'],
      ['COMPANY_NAME', 'Harit Mangal Industries'],
      ['COMPANY_GST', '23AAACH7400M1ZZ'],
      ['COMPANY_ADDRESS', 'Antri, Gwalior, Madhya Pradesh - 474006, India'],
      ['COMPANY_PHONE', '9926308444']
    ];


    const insertSetting = rawDb.prepare(
      'INSERT INTO settings (setting_key, setting_value) VALUES (?, ?) ON CONFLICT(setting_key) DO NOTHING'
    );
    for (const [k, v] of defaultSettings) {
      insertSetting.run(k, v);
    }
    console.log('✅ Settings verified');

    // 3. Live Rates
    const defaultRates = [
      ['Oil', 0.85],
      ['Carbon Black', 0.50],
      ['Steel', 0.30]
    ];
    const insertRate = rawDb.prepare(
      'INSERT INTO live_rates (product_type, unit_price) VALUES (?, ?) ON CONFLICT(product_type) DO NOTHING'
    );
    for (const [pt, rate] of defaultRates) {
      insertRate.run(pt, rate);
    }
    console.log('✅ Live rates verified');

    // 4. Commodity Prices
    const defaultCommodityPrices = [
      ['Pyrolysis Oil', 500, 500],
      ['Carbon Black', 350, 350],
      ['Gas', 200, 200],
      ['Steel', 180, 180]
    ];
    const insertCommodity = rawDb.prepare(
      `INSERT INTO commodity_prices (commodity, current_price, previous_price, trend_direction, change_percentage)
       VALUES (?, ?, ?, 'stable', 0)
       ON CONFLICT(commodity) DO NOTHING`
    );
    for (const [c, cur, prev] of defaultCommodityPrices) {
      insertCommodity.run(c, cur, prev);
    }
    console.log('✅ Commodity prices verified');

    console.log('🎉 SQLite database seeding completed successfully!');
  } catch (error) {
    console.error('❌ Error seeding SQLite database:', error);
  } finally {
    await db.closePool();
  }
}

seed();

