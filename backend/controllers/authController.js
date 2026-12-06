const db = require('../config/db');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { normalizeRole } = require('../middleware/auth');

const { getJwtSecret } = require('../config/jwt');

// Resolved at load time so a missing secret in production fails the deploy loudly.
const JWT_SECRET = getJwtSecret();

const generateToken = (id, role) => {
  return jwt.sign({ id, role: normalizeRole(role) }, JWT_SECRET, {
    expiresIn: '30d',
  });
};

// REGISTER (Public self-registration for Buyers only)
exports.registerUser = async (req, res) => {
  try {
    const rawName = req.body.name || req.body.fullName || req.body.organization || req.body.companyName || req.body.username || '';
    const cleanName = typeof rawName === 'string' ? rawName.trim() : '';
    const cleanEmail = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = req.body.password;

    if (!cleanName || !cleanEmail || !password) {
      return res.status(400).json({ 
        success: false, 
        message: "Please provide full name / organization, email address, and password" 
      });
    }

    if (typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({ 
        success: false, 
        message: "Password must be at least 6 characters long" 
      });
    }

    // Basic email format validation
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(cleanEmail)) {
      return res.status(400).json({ 
        success: false, 
        message: "Please provide a valid email address" 
      });
    }

    // Duplicate email verification (case-insensitive)
    const [existing] = await db.query(
      "SELECT id FROM users WHERE LOWER(TRIM(email)) = ?",
      [cleanEmail]
    );

    if (existing && existing.length > 0) {
      return res.status(400).json({ 
        success: false, 
        message: "An account with this email address already exists. Please sign in instead." 
      });
    }

    // Public registration ALWAYS creates a Buyer account. Internal roles cannot be registered publicly.
    const assignedRole = "Buyer";
    const hashedPassword = await bcrypt.hash(password, 10);

    const [result] = await db.query(
      "INSERT INTO users (name, email, password, role, is_active) VALUES (?, ?, ?, ?, 1)",
      [cleanName, cleanEmail, hashedPassword, assignedRole]
    );

    const newUserId = result.insertId;
    const token = generateToken(newUserId, assignedRole);

    res.status(201).json({ 
      success: true,
      message: "Buyer account registered successfully",
      token,
      user: {
        id: newUserId,
        name: cleanName,
        email: cleanEmail,
        role: assignedRole,
        is_active: 1
      }
    });

  } catch (err) {
    console.error('Registration error:', err);
    res.status(500).json({ success: false, message: "Server error during registration" });
  }
};


// LOGIN
exports.loginUser = async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ success: false, message: "Please provide email and password" });
    }

    const cleanEmail = (email || '').trim().toLowerCase();
    const cleanPassword = typeof password === 'string' ? password.trim() : password;

    const [users] = await db.query(
      "SELECT * FROM users WHERE LOWER(TRIM(email)) = ?",
      [cleanEmail]
    );




    if (users.length === 0) {
      return res.status(401).json({ success: false, message: "Invalid credentials" });
    }

    const user = users[0];

    // Check if account is active
    if (user.is_active === 0 || user.is_active === false) {
      return res.status(403).json({ success: false, message: "Account is deactivated. Please contact an administrator." });
    }

    const isMatch = await bcrypt.compare(cleanPassword, user.password);


    if (!isMatch) {
      return res.status(401).json({ success: false, message: "Invalid credentials" });
    }

    const normalizedRole = normalizeRole(user.role);

    const token = generateToken(user.id, normalizedRole);

    res.json({
      success: true,
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: normalizedRole
      }
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// GET ME - returns current logged in user
exports.getMe = async (req, res) => {
  try {
    const [rows] = await db.query(
      "SELECT id, name, email, role FROM users WHERE id = ?",
      [req.user.id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    const user = rows[0];
    user.role = normalizeRole(user.role);

    res.json({ success: true, user });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: "Server error" });
  }
};