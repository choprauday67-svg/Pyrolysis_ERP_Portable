const db = require('../config/db');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { normalizeRole } = require('../middleware/auth');
const { checkNewPassword, cleanText, isValidEmail, LIMITS } = require('../utils/validation');
const throttle = require('../services/authThrottle');

const { getJwtSecret } = require('../config/jwt');

// Resolved at load time so a missing secret in production fails the deploy loudly.
const JWT_SECRET = getJwtSecret();

// Token lifetime: 12 hours by default (was 30 days). `tv` is the user's
// token_version; protect() rejects the token once that changes.
const TOKEN_TTL = process.env.JWT_EXPIRES_IN || '12h';

const generateToken = (id, role, tokenVersion = 0) => {
  return jwt.sign({ id, role: normalizeRole(role), tv: Number(tokenVersion) || 0 }, JWT_SECRET, {
    expiresIn: TOKEN_TTL,
    algorithm: 'HS256',
  });
};

// REGISTER (Public self-registration for Buyers only)
exports.registerUser = async (req, res) => {
  try {
    const blockedFor = await throttle.registrationBlockedFor(req);
    if (blockedFor) {
      return throttle.sendTooMany(res, blockedFor, "Too many registrations from this network. Please try again later.");
    }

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

    const passwordError = checkNewPassword(password);
    if (passwordError) {
      return res.status(400).json({ success: false, message: passwordError });
    }

    const nameCheck = cleanText(cleanName, { field: 'Name', max: LIMITS.name, required: true });
    if (nameCheck.error) {
      return res.status(400).json({ success: false, message: nameCheck.error });
    }

    // Basic email format validation
    if (!isValidEmail(cleanEmail)) {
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
      [nameCheck.value, cleanEmail, hashedPassword, assignedRole]
    );

    const newUserId = result.insertId;
    await throttle.recordRegistration(req, cleanEmail);
    const token = generateToken(newUserId, assignedRole, 0);

    res.status(201).json({ 
      success: true,
      message: "Buyer account registered successfully",
      token,
      user: {
        id: newUserId,
        name: nameCheck.value,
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

    if (!email || !password || typeof email !== 'string' || typeof password !== 'string') {
      return res.status(400).json({ success: false, message: "Please provide email and password" });
    }

    const cleanEmail = email.trim().toLowerCase();

    const blockedFor = await throttle.loginBlockedFor(req, cleanEmail);
    if (blockedFor) {
      return throttle.sendTooMany(res, blockedFor, "Too many failed sign-in attempts. Please wait 15 minutes and try again.");
    }

    const [users] = await db.query(
      "SELECT id, name, email, password, role, is_active, COALESCE(token_version, 0) AS token_version FROM users WHERE LOWER(TRIM(email)) = ?",
      [cleanEmail]
    );
    const user = users[0];

    // Compare the password as typed; fall back to the trimmed form, which is
    // what earlier versions compared, so existing logins keep working.
    let isMatch = false;
    if (user) {
      isMatch = await bcrypt.compare(password, user.password);
      if (!isMatch && password.trim() !== password) {
        isMatch = await bcrypt.compare(password.trim(), user.password);
      }
    }

    if (!isMatch) {
      await throttle.recordLoginFailure(req, cleanEmail);
      return res.status(401).json({ success: false, message: "Invalid credentials" });
    }

    // Status is checked only after a correct password, so the message does not
    // tell someone guessing whether an account exists.
    if (Number(user.is_active) === 0 || user.is_active === false) {
      return res.status(403).json({ success: false, message: "Account is deactivated. Please contact an administrator." });
    }

    await throttle.clearLoginFailures(cleanEmail);

    const normalizedRole = normalizeRole(user.role);

    const token = generateToken(user.id, normalizedRole, user.token_version);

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