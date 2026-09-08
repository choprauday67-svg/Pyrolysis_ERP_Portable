'use strict';

const db = require('../config/db');

/**
 * inventoryService.js
 * ─────────────────────────────────────────────────────────────────────────────
 * SINGLE SOURCE OF TRUTH for all inventory calculations in Pyrolysis ERP.
 * 
 * Formula: Receipts (Purchases) + Production - Dispatches - Adjustments = Current Stock
 */

/**
 * Returns current inventory levels calculated from production minus sales.
 * Commodity stock = Σ batch outputs (Completed) − Σ sales quantities
 * Tyre stock      = Σ inventory receipts − Σ batch consumption
 */
async function getCurrentStock() {
  // Production totals from completed batches
  const [prodRows] = await db.execute(`
    SELECT
      COALESCE(SUM(oil_output),    0) AS oil,
      COALESCE(SUM(carbon_output), 0) AS carbon,
      COALESCE(SUM(steel_output),  0) AS steel,
      COALESCE(SUM(gas_output),    0) AS gas
    FROM batches WHERE status = 'Completed'
  `);
  const prod = prodRows[0];

  // Sales quantities per product type
  const [salesRows] = await db.execute(
    'SELECT product_type, COALESCE(SUM(quantity), 0) AS sold FROM sales GROUP BY product_type'
  );
  const sold = {};
  salesRows.forEach(s => { sold[s.product_type] = Number(s.sold || 0); });

  const oil    = Math.max(0, Number(prod.oil)    - ((sold['Oil'] || 0) + (sold['Pyrolysis Oil'] || 0)));
  const carbon = Math.max(0, Number(prod.carbon) - (sold['Carbon Black'] || 0));
  const steel  = Math.max(0, Number(prod.steel)  - ((sold['Steel Wire'] || 0) + (sold['Steel'] || 0) + (sold['Recovered Steel Wire'] || 0) + (sold['Scrap Steel Wire'] || 0)));
  const gas    = Math.max(0, Number(prod.gas)    - (sold['Gas']          || 0));

  // Tyre stock
  const [invRow]  = await db.execute('SELECT COALESCE(SUM(weight),      0) AS total_in   FROM inventory');
  const [usedRow] = await db.execute(
    "SELECT COALESCE(SUM(input_tyres), 0) AS total_used FROM batches WHERE status IN ('In-Progress','Completed')"
  );
  const tyresSold  = (sold['Tyres'] || 0);
  const rawTyre    = Number(invRow[0].total_in) - Number(usedRow[0].total_used) - tyresSold;
  const tyres      = Math.max(0, rawTyre);
  const tyreDataGap = rawTyre < 0;

  return { oil, carbon, steel, gas, tyres, tyreDataGap, rawTyre };
}

/**
 * Returns a complete inventory reconciliation view showing opening stock, production, dispatches, and current stock.
 */
async function getReconciliation() {
    const [prodRows] = await db.execute(`
        SELECT
            COALESCE(SUM(oil_output),    0) AS oil,
            COALESCE(SUM(carbon_output), 0) AS carbon,
            COALESCE(SUM(steel_output),  0) AS steel,
            COALESCE(SUM(gas_output),    0) AS gas
        FROM batches WHERE status = 'Completed'
    `);
    const prod = prodRows[0];

    const [salesRows] = await db.execute(
        'SELECT product_type, COALESCE(SUM(quantity), 0) AS sold FROM sales GROUP BY product_type'
    );
    const sold = {};
    salesRows.forEach(s => { sold[s.product_type] = Number(s.sold || 0); });

    const [invRow]  = await db.execute('SELECT COALESCE(SUM(weight), 0) AS total_in FROM inventory');
    const [usedRow] = await db.execute("SELECT COALESCE(SUM(input_tyres), 0) AS total_used FROM batches WHERE status IN ('In-Progress','Completed')");

    const tyresIn = Number(invRow[0].total_in);
    const tyresUsed = Number(usedRow[0].total_used);
    const tyresSold = Number(sold['Tyres'] || 0);
    const oilDispatched = (sold['Oil'] || 0) + (sold['Pyrolysis Oil'] || 0);
    const carbonDispatched = (sold['Carbon Black'] || 0);
    const steelDispatched = (sold['Steel Wire'] || 0) + (sold['Steel'] || 0) + (sold['Recovered Steel Wire'] || 0) + (sold['Scrap Steel Wire'] || 0);
    const gasDispatched = (sold['Gas'] || 0);

    return {
        tyres: {
            receipts: tyresIn,
            consumed: tyresUsed,
            dispatched: tyresSold,
            current_stock: Math.max(0, tyresIn - tyresUsed - tyresSold),
            discrepancy: (tyresIn - tyresUsed - tyresSold) < 0 ? Math.abs(tyresIn - tyresUsed - tyresSold) : 0
        },
        commodities: [
            { name: 'Oil', produced: Number(prod.oil), dispatched: oilDispatched, current_stock: Math.max(0, Number(prod.oil) - oilDispatched) },
            { name: 'Carbon Black', produced: Number(prod.carbon), dispatched: carbonDispatched, current_stock: Math.max(0, Number(prod.carbon) - carbonDispatched) },
            { name: 'Steel Wire', produced: Number(prod.steel), dispatched: steelDispatched, current_stock: Math.max(0, Number(prod.steel) - steelDispatched) },
            { name: 'Gas', produced: Number(prod.gas), dispatched: gasDispatched, current_stock: Math.max(0, Number(prod.gas) - gasDispatched) }
        ]
    };
}

module.exports = {
  getCurrentStock,
  getReconciliation
};
