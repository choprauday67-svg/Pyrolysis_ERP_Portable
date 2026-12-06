const jwt = require('jsonwebtoken');
const db = require('../config/db');

const { getJwtSecret } = require('../config/jwt');

// Resolved at load time so a missing secret in production fails the deploy loudly.
const JWT_SECRET = getJwtSecret();

// ─── Role Normalization ──────────────────────────────────────────────────────
const normalizeRole = (role) => {
  if (!role) return 'Buyer';
  const r = String(role).trim().toLowerCase();
  if (r === 'admin') return 'Admin';
  if (r === 'production employee' || r === 'production_employee' || r === 'employee' || r === 'worker') return 'Production Employee';
  if (r === 'accountant') return 'Accountant';
  if (r === 'buyer' || r === 'customer') return 'Buyer';
  return role;
};


// ─── Token Verification Middleware ──────────────────────────────────────────
// The token proves identity only. Role and active status are read from the
// database on every request, so deactivating a user, changing their role or
// changing their password takes effect immediately (token_version check).
// Tokens issued before token_version existed carry no `tv` and count as 0.
exports.protect = async (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ success: false, message: "Not authorized, no token" });
  }

  const token = authHeader.split(" ")[1];

  let decoded;
  try {
    decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
  } catch (err) {
    return res.status(401).json({ success: false, message: "Invalid or expired token" });
  }

  try {
    const [rows] = await db.execute(
      'SELECT id, role, COALESCE(is_active, 1) AS is_active, COALESCE(token_version, 0) AS token_version FROM users WHERE id = ?',
      [decoded.id]
    );
    const user = rows[0];
    if (!user) {
      return res.status(401).json({ success: false, message: "Account no longer exists" });
    }
    if (Number(user.is_active) === 0) {
      return res.status(401).json({ success: false, message: "Account is deactivated. Please contact an administrator." });
    }
    if (Number(decoded.tv || 0) !== Number(user.token_version)) {
      return res.status(401).json({ success: false, message: "Session expired. Please sign in again." });
    }

    req.user = {
      ...decoded,
      id: Number(user.id),
      role: normalizeRole(user.role)
    };
    next();
  } catch (err) {
    console.error('Auth lookup error:', err.message);
    return res.status(503).json({ success: false, message: "Authentication service unavailable" });
  }
};

// ─── RBAC Role Authorization Middleware ─────────────────────────────────────
// Admin always inherits access to any operational or general resource
exports.authorize = (...roles) => {
  const allowed = roles.map(normalizeRole);
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: "Not authorized, no token" });
    }
    const userRole = normalizeRole(req.user.role);
    
    // Admin has full system access
    if (userRole === 'Admin') {
      return next();
    }

    if (!allowed.includes(userRole)) {
      return res.status(403).json({ 
        success: false,
        message: `Role '${userRole}' is not authorized to access this resource` 
      });
    }
    next();
  };
};

// ─── Admin Only Middleware ──────────────────────────────────────────────────
exports.admin = (req, res, next) => {
  if (req.user && normalizeRole(req.user.role) === 'Admin') {
    next();
  } else {
    return res.status(403).json({ success: false, message: 'Not authorized as an Admin' });
  }
};

exports.normalizeRole = normalizeRole;