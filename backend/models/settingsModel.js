const db = require('../config/db');

const Settings = {
    getAll: async () => {
        const [rows] = await db.execute('SELECT setting_key, setting_value FROM settings');
        return rows;
    },
    
    get: async (key) => {
        const [rows] = await db.execute('SELECT setting_value FROM settings WHERE setting_key = ?', [key]);
        return rows[0] ? rows[0].setting_value : null;
    }
    // Writes moved to FastAPI (backend_py/app/routers/settings.py, Phase 5).
};

module.exports = Settings;
