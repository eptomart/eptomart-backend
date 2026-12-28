// ============================================
// AUTH MIDDLEWARE — JWT Verification
// ============================================
const jwt = require('jsonwebtoken');
const User = require('../models/User');

/**
 * Protect routes — require valid JWT
 */
const protect = async (req, res, next) => {
  let token;

  // Check Authorization header
  if (req.headers.authorization?.startsWith('Bearer ')) {
    token = req.headers.authorization.split(' ')[1];
  }
  // Check cookie
  else if (req.cookies?.token) {
    token = req.cookies.token;
  }

  if (!token) {
    return res.status(401).json({
      success: false,
      message: 'Access denied. Please login.',
    });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(decoded.id).select('-password');

    if (!user) {
      return res.status(401).json({ success: false, message: 'User not found' });
    }

    if (!user.isActive) {
      return res.status(401).json({ success: false, message: 'Account suspended. Contact support.' });
    }

    req.user = user;
    { const denied = require('./marketContext').checkMarketAccess(req); if (denied) return res.status(denied.status).json({ success: false, message: denied.message }); }
    // Super admin "view as customer" (header-driven; no-op otherwise)
    if (req.headers['x-view-as-user']) {
      const err = await require('./viewAsCustomer').applyViewAs(req);
      if (err) return res.status(err.status).json({ success: false, message: err.message });
    }
    next();
  } catch (error) {
    return res.status(401).json({ success: false, message: 'Invalid or expired token' });
  }
};

/**
 * Optional auth — attach user if token exists, don't fail if not
 */
const optionalAuth = async (req, res, next) => {
  let token;

  if (req.headers.authorization?.startsWith('Bearer ')) {
    token = req.headers.authorization.split(' ')[1];
  } else if (req.cookies?.token) {
    token = req.cookies.token;
  }

  if (token) {
    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      req.user = await User.findById(decoded.id).select('-password');
    } catch (_) {
      // Invalid token, just continue without user
    }
  }

  next();
};

module.exports = { protect, optionalAuth };
