const db = require('../config/db');

const Rates = {
    getRate: async (product_type) => {
        const [rows] = await db.execute('SELECT unit_price FROM live_rates WHERE product_type = ?', [product_type]);
        return rows[0] ? rows[0].unit_price : null;
    }
    // Writes moved to FastAPI (backend_py/app/routers/rates.py, Phase 5).
};

module.exports = Rates;

