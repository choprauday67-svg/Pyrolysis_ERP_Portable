const db = require('../config/db');

// The /api/sales routes moved to FastAPI in Phase 5
// (backend_py/app/routers/sales.py). create stays for order shipping
// (bookingController, inside its 'stock' transaction); getBuyerInsights for
// reports.
const Sales = {
    create: async (data) => {
        const { product_type, quantity, price_per_unit, buyer, date } = data;
        // booking_id links an order shipment to its stock movement (Phase 3 / C5).
        const [result] = await db.execute(
            'INSERT INTO sales (product_type, quantity, price_per_unit, buyer, date, booking_id) VALUES (?, ?, ?, ?, ?, ?)',
            [product_type, quantity, price_per_unit, buyer, date, data.booking_id || null]
        );
        return result.insertId;
    },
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
