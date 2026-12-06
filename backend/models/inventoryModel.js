const db = require('../config/db');

// The /api/inventory routes moved to FastAPI in Phase 5
// (backend_py/app/routers/inventory.py). This read remains for the dashboard.
const Inventory = {
    getTotalSummary: async () => {
        // Calculate total available stock (sum of all inventory weight minus sum of all batches input_tyres)
        const [invRows] = await db.execute('SELECT SUM(weight) as total_in FROM inventory');
        const [batchRows] = await db.execute("SELECT SUM(input_tyres) as total_used FROM batches WHERE status IN ('In-Progress', 'Completed')");
        
        const totalIn = invRows[0].total_in || 0;
        const totalUsed = batchRows[0].total_used || 0;
        
        return {
            total_received: parseFloat(totalIn),
            total_used: parseFloat(totalUsed),
            current_stock: parseFloat(totalIn) - parseFloat(totalUsed)
        };
    }
};

module.exports = Inventory;
