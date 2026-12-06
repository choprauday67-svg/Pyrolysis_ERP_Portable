const db = require('../config/db');

const Batch = {
    getAll: async () => {
        const [rows] = await db.execute('SELECT * FROM batches ORDER BY date DESC');
        return rows;
    },

    getById: async (id) => {
        const [rows] = await db.execute('SELECT * FROM batches WHERE id = ?', [id]);
        return rows[0];
    },

    // Phase 3 / C4: outputs and end_time are now stored on create (they were
    // silently dropped before). Validation lives in batchController.
    create: async (data) => {
        const { batch_number, input_tyres, status, start_time, end_time, date } = data;
        const dateStr = date ? (typeof date === 'string' ? date : date.toISOString().slice(0, 10)) : new Date().toISOString().slice(0, 10);
        const startTimeStr = start_time ? (typeof start_time === 'string' ? start_time : start_time.toISOString().slice(0, 19).replace('T', ' ')) : null;
        const outputs = ['oil_output', 'carbon_output', 'steel_output', 'gas_output'].map((f) =>
            data[f] === undefined ? null : data[f]);
        const [result] = await db.execute(
            `INSERT INTO batches (batch_number, input_tyres, oil_output, carbon_output, steel_output, gas_output, status, start_time, end_time, date)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [batch_number, input_tyres, ...outputs, status || 'Planned', startTimeStr, end_time || null, dateStr]
        );
        return result.insertId;
    },

    update: async (id, data) => {
        const fields = [];
        const values = [];

        // Dynamic update fields
        const possibleFields = ['batch_number', 'input_tyres', 'oil_output', 'gas_output', 'carbon_output', 'steel_output', 'status', 'start_time', 'end_time', 'date'];
        
        possibleFields.forEach(field => {
            if (data[field] !== undefined) {
                fields.push(`${field} = ?`);
                values.push(data[field]);
            }
        });

        if (fields.length === 0) return 0;

        values.push(id);
        const [result] = await db.execute(
            `UPDATE batches SET ${fields.join(', ')} WHERE id = ?`,
            values
        );
        return result.affectedRows;
    },

    delete: async (id) => {
        const [result] = await db.execute('DELETE FROM batches WHERE id = ?', [id]);
        return result.affectedRows;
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
