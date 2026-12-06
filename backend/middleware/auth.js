const jwt = require('jsonwebtoken');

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
exports.protect = (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ success: false, message: "Not authorized, no token" });
  }

  const token = authHeader.split(" ")[1];

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = {
      ...decoded,
      role: normalizeRole(decoded.role)
    };
    next();
  } catch (err) {
    return res.status(401).json({ success: false, message: "Invalid or expired token" });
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