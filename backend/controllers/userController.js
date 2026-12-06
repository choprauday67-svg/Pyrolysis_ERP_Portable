'use strict';

const bcrypt = require('bcryptjs');
const db = require('../config/db');
const User = require('../models/userModel');
const { normalizeRole } = require('../middleware/auth');
const { checkNewPassword, cleanText, isValidEmail, LIMITS } = require('../utils/validation');

// Get all users
exports.getAllUsers = async (req, res) => {
    try {
        const users = await User.getAll();
        res.json({ success: true, users });
    } catch (err) {
        console.error('Error fetching users:', err);
        res.status(500).json({ success: false, message: 'Unable to fetch user list' });
    }
};

// Get single user by ID
exports.getUserById = async (req, res) => {
    try {
        const user = await User.getById(req.params.id);
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }
        res.json({ success: true, user });
    } catch (err) {
        console.error('Error fetching user:', err);
        res.status(500).json({ success: false, message: 'Unable to fetch user' });
    }
};

// Create a new user (Admin only)
exports.createUser = async (req, res) => {
    try {
        const { name, email, password, role, is_active } = req.body;

        if (!name || !email || !password) {
            return res.status(400).json({ success: false, message: 'Name, email, and password are required' });
        }

        const passwordError = checkNewPassword(password);
        if (passwordError) {
            return res.status(400).json({ success: false, message: passwordError });
        }

        const nameCheck = cleanText(name, { field: 'Name', max: LIMITS.name, required: true });
        if (nameCheck.error) {
            return res.status(400).json({ success: false, message: nameCheck.error });
        }
        if (typeof email !== 'string' || !isValidEmail(email.trim().toLowerCase())) {
            return res.status(400).json({ success: false, message: 'Please provide a valid email address' });
        }

        const validRoles = ['Admin', 'Production Employee', 'Accountant', 'Buyer'];
        const normalized = normalizeRole(role || 'Buyer');
        if (!validRoles.includes(normalized)) {
            return res.status(400).json({ success: false, message: `Invalid role. Allowed roles: ${validRoles.join(', ')}` });
        }


        const existing = await User.findByEmail(email);
        if (existing) {
            return res.status(400).json({ success: false, message: 'A user with this email already exists' });
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        const insertId = await User.create({
            name: nameCheck.value,
            email: email.trim().toLowerCase(),
            password: hashedPassword,
            role: normalized,
            is_active: is_active !== false && is_active !== 0
        });

        const createdUser = await User.getById(insertId);
        res.status(201).json({
            success: true,
            message: 'User created successfully',
            user: createdUser
        });
    } catch (err) {
        console.error('Error creating user:', err);
        res.status(500).json({ success: false, message: 'Server error while creating user' });
    }
};

// Update user details and role
exports.updateUser = async (req, res) => {
    try {
        const targetId = Number(req.params.id);
        const currentAdminId = req.user && req.user.id;

        const existing = await User.getById(targetId);
        if (!existing) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }

        const { name, email, password, role, is_active } = req.body;
        const newRole = role ? normalizeRole(role) : existing.role;
        const activeState = is_active !== undefined ? (is_active ? 1 : 0) : existing.is_active;

        const validRoles = ['Admin', 'Production Employee', 'Accountant', 'Buyer'];
        if (role && !validRoles.includes(newRole)) {
            return res.status(400).json({ success: false, message: `Invalid role. Allowed roles: ${validRoles.join(', ')}` });
        }

        // Guard: Prevent Admin from removing their own Admin role or deactivating their own account
        if (currentAdminId === targetId) {
            if (newRole !== 'Admin') {
                return res.status(400).json({
                    success: false,
                    message: 'Cannot revoke your own Admin access. Another administrator must change your role.'
                });
            }
            if (activeState === 0) {
                return res.status(400).json({
                    success: false,
                    message: 'Cannot deactivate your own administrator account.'
                });
            }
        }

        if (name !== undefined) {
            const nameCheck = cleanText(name, { field: 'Name', max: LIMITS.name, required: true });
            if (nameCheck.error) {
                return res.status(400).json({ success: false, message: nameCheck.error });
            }
        }
        if (email !== undefined && email !== '' && (typeof email !== 'string' || !isValidEmail(email.trim().toLowerCase()))) {
            return res.status(400).json({ success: false, message: 'Please provide a valid email address' });
        }

        // Email uniqueness check if changing email
        if (email && email.toLowerCase() !== existing.email.toLowerCase()) {
            const emailInUse = await User.findByEmail(email);
            if (emailInUse && emailInUse.id !== targetId) {
                return res.status(400).json({ success: false, message: 'Email already in use by another user' });
            }
        }

        let hashedPassword = null;
        if (password && password.trim()) {
            const passwordError = checkNewPassword(password);
            if (passwordError) {
                return res.status(400).json({ success: false, message: passwordError });
            }
            hashedPassword = await bcrypt.hash(password, 10);
        }

        // Role, status or password changes end the user's existing sessions.
        const revokeSessions = Boolean(hashedPassword)
            || normalizeRole(newRole) !== normalizeRole(existing.role)
            || Number(activeState) !== Number(existing.is_active);

        const updatedUser = await User.update(targetId, {
            name: (name || existing.name).trim(),
            email: (email || existing.email).trim().toLowerCase(),
            password: hashedPassword,
            role: newRole,
            is_active: activeState,
            revokeSessions
        });

        res.json({
            success: true,
            message: 'User updated successfully',
            user: updatedUser
        });
    } catch (err) {
        console.error('Error updating user:', err);
        res.status(500).json({ success: false, message: 'Server error while updating user' });
    }
};

// Toggle user activation status
exports.toggleUserStatus = async (req, res) => {
    try {
        const targetId = Number(req.params.id);
        const currentAdminId = req.user && req.user.id;

        const existing = await User.getById(targetId);
        if (!existing) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }

        const { is_active } = req.body;
        const newStatus = is_active !== undefined ? (is_active ? 1 : 0) : (existing.is_active ? 0 : 1);

        // Guard: Prevent Admin from deactivating their own account
        if (currentAdminId === targetId && newStatus === 0) {
            return res.status(400).json({
                success: false,
                message: 'Cannot deactivate your own administrator account.'
            });
        }

        const updatedUser = await User.setStatus(targetId, newStatus);
        res.json({
            success: true,
            message: `User account ${newStatus ? 'activated' : 'deactivated'} successfully`,
            user: updatedUser
        });
    } catch (err) {
        console.error('Error updating user status:', err);
        res.status(500).json({ success: false, message: 'Server error while updating user status' });
    }
};

// Delete user (Admin only)
exports.deleteUser = async (req, res) => {
    try {
        const targetId = Number(req.params.id);
        const currentAdminId = req.user && req.user.id;

        if (currentAdminId === targetId) {
            return res.status(400).json({
                success: false,
                message: 'Cannot delete your own administrator account.'
            });
        }

        const existing = await User.getById(targetId);
        if (!existing) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }

        // Phase 3 / H6: deleting a user used to delete their orders too
        // (ON DELETE CASCADE) and blank out who verified payments. Users with
        // business history are deactivated instead.
        const [[orders]] = await db.execute('SELECT COUNT(*) AS n FROM bookings WHERE user_id = ?', [targetId]);
        const [[verified]] = await db.execute('SELECT COUNT(*) AS n FROM bookings WHERE payment_verified_by = ?', [targetId]);
        if (Number(orders.n) > 0 || Number(verified.n) > 0) {
            const parts = [];
            if (Number(orders.n) > 0) parts.push(`${orders.n} order${Number(orders.n) === 1 ? '' : 's'}`);
            if (Number(verified.n) > 0) parts.push(`${verified.n} verified payment${Number(verified.n) === 1 ? '' : 's'}`);
            return res.status(409).json({
                success: false,
                message: `This user has ${parts.join(' and ')} on record, so they can't be deleted. Deactivate the account instead.`
            });
        }

        await User.delete(targetId);
        res.json({ success: true, message: 'User deleted successfully' });
    } catch (err) {
        if (err && (err.code === '23503' || err.code === 'SQLITE_CONSTRAINT_FOREIGNKEY')) {
            return res.status(409).json({
                success: false,
                message: "This user has records that depend on the account, so it can't be deleted. Deactivate the account instead."
            });
        }
        console.error('Error deleting user:', err);
        res.status(500).json({ success: false, message: 'Server error while deleting user' });
    }
};
