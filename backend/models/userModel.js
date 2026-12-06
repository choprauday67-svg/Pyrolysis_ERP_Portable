'use strict';

const db = require('../config/db');

// Get all users (excluding password)
exports.getAll = async () => {
    const [rows] = await db.execute(
        'SELECT id, name, email, role, COALESCE(is_active, 1) AS is_active, created_at, updated_at FROM users ORDER BY id ASC'
    );
    return rows;
};

// Get single user by ID (excluding password)
exports.getById = async (id) => {
    const [rows] = await db.execute(
        'SELECT id, name, email, role, COALESCE(is_active, 1) AS is_active, created_at, updated_at FROM users WHERE id = ?',
        [id]
    );
    return rows[0] || null;
};

// Find user by email (includes password hash for auth)
exports.findByEmail = async (email) => {
    const [rows] = await db.execute(
        'SELECT id, name, email, password, role, COALESCE(is_active, 1) AS is_active, created_at, updated_at FROM users WHERE email = ?',
        [email]
    );
    return rows[0] || null;
};

// Create a new user
exports.create = async ({ name, email, password, role = 'Buyer', is_active = 1 }) => {
    const activeVal = is_active ? 1 : 0;
    const [result] = await db.execute(
        'INSERT INTO users (name, email, password, role, is_active) VALUES (?, ?, ?, ?, ?)',
        [name, email, password, role, activeVal]
    );
    return result.insertId;
};

// Update user details.
// revokeSessions: increments token_version so every token issued before this
// change is rejected by protect() (used for role, status and password changes).
exports.update = async (id, { name, email, password, role, is_active, revokeSessions = false }) => {
    const bump = revokeSessions ? 1 : 0;
    if (password) {
        await db.execute(
            'UPDATE users SET name = ?, email = ?, password = ?, role = ?, is_active = ?, token_version = COALESCE(token_version, 0) + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
            [name, email, password, role, is_active ? 1 : 0, bump, id]
        );
    } else {
        await db.execute(
            'UPDATE users SET name = ?, email = ?, role = ?, is_active = ?, token_version = COALESCE(token_version, 0) + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
            [name, email, role, is_active ? 1 : 0, bump, id]
        );
    }
    return exports.getById(id);
};

// Set active status. Any status change ends the user's existing sessions.
exports.setStatus = async (id, is_active) => {
    await db.execute(
        'UPDATE users SET is_active = ?, token_version = COALESCE(token_version, 0) + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [is_active ? 1 : 0, id]
    );
    return exports.getById(id);
};

// Delete user
exports.delete = async (id) => {
    const [result] = await db.execute(
        'DELETE FROM users WHERE id = ?',
        [id]
    );
    return result.affectedRows > 0;
};