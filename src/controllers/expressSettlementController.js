// EPTOMART EXPRESS — daily store accounts: super admin (every store, fee terms, mark paid) and owner (read-only, own store).
const mongoose = require('mongoose');
const ExpressStore = require('../models/ExpressStore');
const ExpressOrder = require('../models/ExpressOrder');
const ExpressAuditLog = require('../models/ExpressAuditLog');
const Settlement = require('../models/ExpressSettlement');
const Commission = require('../models/ExpressCommission');
const State = require('../models/ExpressSettlementState');
const svc = require('../services/expressSettlementService');

const fail = (res, status, message) => res.status(status).json({ success: false, message });
const run = (label, fn) => async (req, res) => {
  try { await fn(req, res); } catch (e) { console.error(`[express.settlement.${label}]`, e); fail(res, 500, 'Could not load or save the daily accounts'); }
};
const validId = (v) => typeof v === 'string' && mongoose.isValidObjectId(v);
const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
const audit = (req, action, store, meta) => ExpressAuditLog.create({ actorType: 'admin', actorName: req.user?.name || 'Super admin', action, store, meta });
const PAGE = 60;

const find = async (query, { store, status, from, to, before }) => {
  const q = { ...query };
  if (store) q.store = store;
  if (['pending', 'paid', 'nothing_due'].includes(status)) q.status = status;
  const d = {};
  if (isDay(from)) d.$gte = from;
  if (isDay(to)) d.$lte = to;
  if (isDay(before)) d.$lt = before;
  if (Object.keys(d).length) q.dateISO = d;
  return Settlement.find(q).select('-lines').sort({ dateISO: -1, _id: 1 }).limit(PAGE).populate('store', 'name code').lean();
};

// GET /settlements/overview — each store's terms, today so far, and what is waiting to be paid
exports.overview = run('overview', async (req, res) => {
  const state = await svc.getState();
  const [stores, terms, pending, held] = await Promise.all([
    ExpressStore.find({}).select('name code isArchived').sort({ name: 1 }).lean(),
    Commission.find({}).lean(),
    Settlement.aggregate([{ $match: { status: 'pending' } }, { $group: { _id: '$store', amount: { $sum: '$payable' }, days: { $sum: 1 } } }]),
    // Paid orders that were cancelled without the customer getting the money back
    ExpressOrder.find({ ...svc.DONE, orderStatus: 'cancelled', createdAt: { $gte: svc.dayStart(state.startISO) },
      $expr: { $gt: [{ $subtract: ['$pricing.total', { $ifNull: ['$pricing.refundedAmount', 0] }] }, 0.004] } })
      .select('orderId store pricing.total pricing.refundedAmount createdAt').sort({ createdAt: -1 }).limit(100).lean(),
  ]);
  const by = (rows, key) => new Map(rows.map((r) => [String(r[key]), r]));
  const termOf = by(terms, 'store'), dueOf = by(pending, '_id');
  const rows = [];
  for (const s of stores) {
    const id = String(s._id), t = termOf.get(id), due = dueOf.get(id);
    if (s.isArchived && !due) continue;
    const [open, last] = await Promise.all([svc.openDay(s._id, state), Settlement.findOne({ store: s._id }).sort({ dateISO: -1 }).select('carryForward').lean()]);
    rows.push({ storeId: id, name: s.name, code: s.code, feePct: t?.feePct ?? svc.MIN_FEE_PCT, discountPct: t?.discountPct || 0, chargedPct: svc.chargedPct(t),
      open, pendingAmount: svc.r2(due?.amount), pendingDays: due?.days || 0, carryForward: last?.carryForward || 0 });
  }
  res.json({ success: true, startISO: state.startISO, lastClosedISO: state.lastClosedISO, minFeePct: svc.MIN_FEE_PCT, razorpayPct: svc.RAZORPAY_PCT, rows,
    held: held.map((o) => ({ _id: o._id, orderId: o.orderId, store: o.store, amount: svc.r2(o.pricing.total - (o.pricing.refundedAmount || 0)) })) });
});

// GET /settlements?storeId&status&from&to&before
exports.list = run('list', async (req, res) => {
  if (req.query.storeId && !validId(req.query.storeId)) return fail(res, 400, 'Invalid store');
  const settlements = await find({}, { ...req.query, store: req.query.storeId });
  res.json({ success: true, settlements, hasMore: settlements.length === PAGE });
});

exports.get = run('get', async (req, res) => {
  const s = validId(req.params.id) && await Settlement.findById(req.params.id).populate('store', 'name code').lean();
  if (!s) return fail(res, 404, 'Statement not found');
  res.json({ success: true, settlement: s });
});

// POST /settlements/:id/paid { reference, mode } — records a transfer made outside the app; no money is moved here
exports.markPaid = run('markPaid', async (req, res) => {
  if (!validId(req.params.id)) return fail(res, 404, 'Statement not found');
  const reference = String(req.body.reference || '').trim().slice(0, 80);
  if (!reference) return fail(res, 400, 'Enter the UTR / transaction number of the transfer');
  const mode = ['bank', 'upi', 'cash'].includes(req.body.mode) ? req.body.mode : 'bank';
  const s = await Settlement.findOneAndUpdate({ _id: req.params.id, status: 'pending' },
    { $set: { status: 'paid', paid: { at: new Date(), by: req.user?.name || 'Super admin', mode, reference } } }, { new: true }).select('-lines').lean();
  if (!s) return fail(res, 409, 'This statement is already paid or has nothing to pay');
  await audit(req, 'settlement.paid', s.store, { dateISO: s.dateISO, amount: s.payable, mode, reference });
  res.json({ success: true, settlement: s });
});

// POST /settlements/:id/unpaid — undo a mistaken "paid"
exports.markUnpaid = run('markUnpaid', async (req, res) => {
  if (!validId(req.params.id)) return fail(res, 404, 'Statement not found');
  const was = await Settlement.findOneAndUpdate({ _id: req.params.id, status: 'paid' }, { $set: { status: 'pending' }, $unset: { paid: 1 } }).select('-lines').lean();
  if (!was) return fail(res, 409, 'This statement is not marked as paid');
  await audit(req, 'settlement.unpaid', was.store, { dateISO: was.dateISO, amount: was.payable, was: was.paid });
  res.json({ success: true });
});

// PATCH /stores/:storeId/platform-fee { feePct, discountPct }
exports.setTerms = run('setTerms', async (req, res) => {
  const store = validId(req.params.storeId) && await ExpressStore.findById(req.params.storeId).select('_id').lean();
  if (!store) return fail(res, 404, 'Store not found');
  const num = (v) => (v === '' || v === null || v === undefined ? NaN : svc.r2(Number(v)));
  const feePct = num(req.body.feePct), discountPct = num(req.body.discountPct);
  if (!(feePct >= svc.MIN_FEE_PCT && feePct <= 100)) return fail(res, 400, `The platform fee must be at least ${svc.MIN_FEE_PCT}%`);
  if (!(discountPct >= 0 && discountPct <= feePct)) return fail(res, 400, 'The discount must be between 0 and the platform fee');
  const terms = { feePct, discountPct };
  await Commission.findOneAndUpdate({ store: store._id }, { $set: { ...terms, updatedBy: req.user?.name || 'Super admin' } }, { upsert: true });
  await audit(req, 'settlement.terms', store._id, terms);
  res.json({ success: true, ...terms, chargedPct: svc.chargedPct(terms) });
});

// PATCH /settlements/start { startISO } — orders placed from this day on are settled
exports.setStart = run('setStart', async (req, res) => {
  const { startISO } = req.body;
  if (!isDay(startISO) || startISO > svc.isoOf(new Date())) return fail(res, 400, 'Choose today or an earlier day');
  await svc.getState();
  // Once a day is closed its statements stand, so the start can no longer move
  const s = await State.findOneAndUpdate({ key: 'default', lastClosedISO: null }, { $set: { startISO } }, { new: true }).lean();
  if (!s) return fail(res, 409, 'The first day is already closed, so the start date can no longer change');
  await audit(req, 'settlement.start', null, { startISO });
  res.json({ success: true, startISO });
});

// ── Owner / accountant: own store only ──
exports.mine = run('mine', async (req, res) => {
  const store = new mongoose.Types.ObjectId(String(req.manager.store));
  const state = await svc.getState();
  const [settlements, terms, open] = await Promise.all([find({}, { before: req.query.before, store }), Commission.findOne({ store }).lean(), svc.openDay(store, state)]);
  res.json({ success: true, settlements, hasMore: settlements.length === PAGE, open, chargedPct: svc.chargedPct(terms), razorpayPct: svc.RAZORPAY_PCT });
});
exports.mineOne = run('mineOne', async (req, res) => {
  const s = validId(req.params.id) && await Settlement.findOne({ _id: req.params.id, store: req.manager.store }).lean();
  if (!s) return fail(res, 404, 'Statement not found');
  res.json({ success: true, settlement: s });
});
