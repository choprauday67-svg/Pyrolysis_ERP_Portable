const db = require('../config/db');

// The /api/batches and /api/production routes (and batch writes) moved to
// FastAPI in Phase 5 (backend_py/app/routers/batches.py). These reads remain
// for analytics, the dashboard and reports.
const Batch = {
    getAll: async () => {
        const [rows] = await db.execute('SELECT * FROM batches ORDER BY date DESC');
        return rows;
    },

    getSummary: async () => {
        const [rows] = await db.execute(`
            SELECT 
                SUM(oil_output) as total_oil, 
                SUM(carbon_output) as total_carbon, 
                SUM(steel_output) as total_steel,
                SUM(gas_output) as total_gas,
                SUM(input_tyres) as total_input,
                AVG(CASE WHEN input_tyres > 0 THEN (oil_output / input_tyres) * 100 ELSE 0 END) as avg_efficiency
            FROM batches
            WHERE status = 'Completed'
        `);
        return rows[0];
    }
};

module.exports = Batch;
