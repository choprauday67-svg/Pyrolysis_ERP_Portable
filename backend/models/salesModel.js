const db = require('../config/db');

// The /api/sales routes moved to FastAPI in Phase 5 (backend_py/app/routers/
// sales.py); order shipping records its sale there too (step 6).
// getBuyerInsights stays for the dashboard and reports.
const Sales = {
    getBuyerInsights: async () => {
        const [rows] = await db.execute(`
            SELECT 
                buyer, 
                SUM(quantity * price_per_unit) as total_profit, 
                SUM(quantity) as total_output, 
                AVG(price_per_unit) as avg_price 
            FROM sales 
            GROUP BY buyer 
            ORDER BY total_profit DESC 
            LIMIT 5
        `);
        return rows;
    }
};

module.exports = Sales;
