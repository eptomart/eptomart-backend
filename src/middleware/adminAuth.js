// ============================================
// ADMIN AUTH MIDDLEWARE — Role-Based Access Control
// Roles:  superAdmin > admin > seller > user
//
// superAdmin: full system access, can create sellers/admins
// admin:      view & confirm orders, coordinate with sellers ONLY
//             (no analytics, no product management, no user management)
// ============================================
const { protect } = require('./auth');
const { enabled: marketsOn } = require('../utils/marketContext');

// Which market a request is for is only known while MULTI_MARKET is on. While it is off, everything under /api/koyambedu is the
// default (Chennai) market, so owners of any market are kept out.
const MARKETS_OFF = 'Markets are not switched on yet, so market owner access is not available';

/**
 * Admin or SuperAdmin — both can enter the admin panel
 * Regular admin is further restricted per-route or per-controller
 */
const adminOnly = (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ success: false, message: 'Not authenticated' });
  }
  // Market owner = a normal USER linked to a wholesale market (no admin role). Allowed on Koyambedu + market lookup only.
  if (req.user.role === 'user' && (req.user.marketIds || []).length > 0) {
    if (!marketsOn()) return res.status(403).json({ success: false, message: MARKETS_OFF });
    if (/^\/api\/(koyambedu|markets\/mine|auth)/i.test(req.originalUrl || '')) return next();
    return res.status(403).json({ success: false, message: 'Market owners can only manage their Koyambedu market' });
  }
  if (!['admin', 'superAdmin'].includes(req.user.role)) {
    return res.status(403).json({ success: false, message: 'Admin access required' });
  }
  // A legacy market owner (admin whose ONLY permission is koyambedu, tied to a market) may use Koyambedu + market lookup only.
  const u = req.user;
  const perms = u.permissions || [];
  const marketOwner = u.role === 'admin' && (u.marketIds || []).length > 0 && perms.length > 0 && perms.every((p) => p === 'koyambedu');
  if (marketOwner && !marketsOn()) return res.status(403).json({ success: false, message: MARKETS_OFF });
  if (marketOwner && !/^\/api\/(koyambedu|markets\/mine|auth)/i.test(req.originalUrl || '')) {
    return res.status(403).json({ success: false, message: 'Market owners can only manage their Koyambedu market' });
  }
  next();
};

/**
 * Super Admin only — full system access
 */
const superAdminOnly = (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ success: false, message: 'Not authenticated' });
  }
  if (req.user.role !== 'superAdmin') {
    return res.status(403).json({ success: false, message: 'Super Admin access required' });
  }
  next();
};

/**
 * Per-module permission guard — place AFTER adminOnly/superAdminOnly
 * SuperAdmin bypasses all permission checks (has everything)
 */
const requirePermission = (module) => (req, res, next) => {
  if (req.user.role === 'superAdmin') return next();
  if (!req.user.permissions || !req.user.permissions.includes(module)) {
    return res.status(403).json({
      success: false,
      message: `Access denied: your account does not have permission for the '${module}' module`,
    });
  }
  next();
};

/**
 * Combined shorthand: protect + adminOnly
 */
const protectAdmin      = [protect, adminOnly];
const protectSuperAdmin = [protect, superAdminOnly];

module.exports = { adminOnly, superAdminOnly, protectAdmin, protectSuperAdmin, requirePermission };
