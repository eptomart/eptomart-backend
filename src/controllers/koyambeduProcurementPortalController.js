// ============================================
// KOYAMBEDU — Procurement Manager portal
//   Super Admin : create / list / reset password / enable-disable procurement managers
//   Manager     : login, and a read/limited-write view of the procurement list + order printing
// The manager's token has its own `type` claim, so it can never be used on any other admin route.
// Customer phone numbers are never returned (the shared controllers only give phones to role 'superAdmin').
// ============================================
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const Manager = require('../models/KoyambeduProcurementManager');
const kbd = require('./koyambeduController');

const fail = (res, s, m) => res.status(s).json({ success: false, message: m });
const TYPE = 'kbdProcurement';
const sign = (m) => jwt.sign({ id: m._id, type: TYPE }, process.env.JWT_SECRET, { expiresIn: '30d' });
const shape = (m) => ({ _id: m._id, name: m.name, username: m.username, isActive: m.isActive, lastLoginAt: m.lastLoginAt, createdAt: m.createdAt });
const genPassword = () => crypto.randomBytes(5).toString('base64').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).padEnd(8, 'x') + Math.floor(10 + Math.random() * 90);

// ── Super Admin ──
exports.adminList = async (req, res) => {
  try { res.json({ success: true, managers: (await Manager.find({}).sort({ createdAt: -1 }).lean()).map(shape) }); }
  catch (e) { fail(res, 500, 'Could not load procurement managers'); }
};
exports.adminCreate = async (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    const username = String(req.body.username || '').trim().toLowerCase().replace(/\s+/g, '');
    if (!name) return fail(res, 400, 'Enter the manager\'s name');
    if (username.length < 3) return fail(res, 400, 'User ID must be at least 3 characters');
    if (await Manager.exists({ username })) return fail(res, 409, 'That User ID is already taken');
    const password = String(req.body.password || '').trim() || genPassword();
    if (password.length < 6) return fail(res, 400, 'Password must be at least 6 characters');
    const m = await Manager.create({ name, username, password, createdBy: req.user._id });
    // The plain password is returned ONCE so the Super Admin can share it with the login link.
    res.status(201).json({ success: true, manager: shape(m), credentials: { username, password, loginPath: '/procurement/login' } });
  } catch (e) { console.error('[procMgr.create]', e); fail(res, 500, 'Could not create the procurement manager'); }
};
exports.adminUpdate = async (req, res) => {
  try {
    const m = await Manager.findById(req.params.id).select('+password');
    if (!m) return fail(res, 404, 'Not found');
    if (typeof req.body.name === 'string' && req.body.name.trim()) m.name = req.body.name.trim();
    if (req.body.isActive !== undefined) m.isActive = !!req.body.isActive;
    let credentials = null;
    if (req.body.resetPassword) {
      const password = String(req.body.password || '').trim() || genPassword();
      if (password.length < 6) return fail(res, 400, 'Password must be at least 6 characters');
      m.password = password; credentials = { username: m.username, password, loginPath: '/procurement/login' };
    }
    await m.save();
    res.json({ success: true, manager: shape(m), credentials });
  } catch (e) { fail(res, 500, 'Could not save'); }
};
exports.adminDelete = async (req, res) => {
  try { await Manager.findByIdAndDelete(req.params.id); res.json({ success: true }); }
  catch (e) { fail(res, 500, 'Could not delete'); }
};

// ── Manager login + guard ──
exports.login = async (req, res) => {
  try {
    const username = String(req.body.username || '').trim().toLowerCase();
    const m = await Manager.findOne({ username }).select('+password');
    if (!m || !(await m.matchPassword(req.body.password))) return fail(res, 401, 'Wrong User ID or password');
    if (!m.isActive) return fail(res, 403, 'This account is switched off. Contact Eptomart admin.');
    m.lastLoginAt = new Date(); await Manager.updateOne({ _id: m._id }, { $set: { lastLoginAt: m.lastLoginAt } });
    res.json({ success: true, token: sign(m), manager: shape(m) });
  } catch (e) { fail(res, 500, 'Login failed'); }
};

exports.protectProcurementManager = async (req, res, next) => {
  const token = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.split(' ')[1] : null;
  if (!token) return fail(res, 401, 'Please log in.');
  try {
    const d = jwt.verify(token, process.env.JWT_SECRET);
    if (d.type !== TYPE) return fail(res, 401, 'Invalid session');
    const m = await Manager.findById(d.id);
    if (!m || !m.isActive) return fail(res, 401, 'Account not available');
    // Shape the shared controllers expect (they credit req.user by id/name). Role is deliberately NOT admin/superAdmin.
    req.user = { _id: m._id, name: m.name, email: m.username, role: 'procurementManager' };
    req.procurementManager = m;
    next();
  } catch { return fail(res, 401, 'Invalid or expired session'); }
};
exports.me = (req, res) => res.json({ success: true, manager: shape(req.procurementManager) });

// Same procurement report as the Super Admin sees, minus selling values (the manager buys; he doesn't need sale prices).
exports.report = (req, res) => {
  const json = res.json.bind(res);
  res.json = (body) => {
    if (body && Array.isArray(body.products)) body = { ...body, products: body.products.map(({ totalValue, ...p }) => p) };
    return json(body);
  };
  return kbd.adminProcurementReport(req, res);
};
