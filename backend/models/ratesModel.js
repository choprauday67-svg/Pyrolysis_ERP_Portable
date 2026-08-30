const db = require('../config/db');

const Rates = {
    getAll: async () => {
        const [rows] = await db.execute('SELECT * FROM live_rates');
        return rows;
    },
    getRate: async (product_type) => {
        const [rows] = await db.execute('SELECT unit_price FROM live_rates WHERE product_type = ?', [product_type]);
        return rows[0] ? rows[0].unit_price : null;
    },
    update: async (product_type, unit_price) => {
        const [result] = await db.execute(
            'INSERT INTO live_rates (product_type, unit_price) VALUES (?, ?) ON CONFLICT(product_type) DO UPDATE SET unit_price = EXCLUDED.unit_price, updated_at = CURRENT_TIMESTAMP',
            [product_type, unit_price]
        );
        return result.affectedRows;
    }
};

module.exports = Rates;

