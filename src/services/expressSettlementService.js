// ============================================
// EPTOMART EXPRESS — Daily store accounts
//
// Eptomart collects the customer's money. After each day ends (Indian time) every store gets one statement:
//     order value (items + delivery − coupon)                       of orders delivered that day
//   − refunds for declined / cancelled items                        wallet or original payment
//   − automatic "not fresh" wallet credits, and wallet money the store owner gave away
//   − platform fee: (store's fee % − store's discount) × (order value − refunds)
//   − Razorpay: ₹2.10 per ₹100 of the part paid online              kept by Razorpay even when the order is refunded
//   = payout. Below zero, it is taken from the next day's payout.
//
// The flat platform fee the customer pays at checkout is Eptomart's own (the invoice bills it separately), so it is
// not part of the store's order value. Counter (POS) sales are not here: the store already holds that money.
//
// Every close compares what an order SHOULD be settled at with what its earlier lines add up to and books only the
// difference. So a late refund or freshness credit lands on the next statement, and a repeated run books nothing.
// ============================================
const ExpressOrder = require('../models/ExpressOrder');
const ExpressStore = require('../models/ExpressStore');
const ExpressWallet = require('../models/ExpressWallet');
const Settlement = require('../models/ExpressSettlement');
const Commission = require('../models/ExpressCommission');
const State = require('../models/ExpressSettlementState');

const MIN_FEE_PCT = 10;
const RAZORPAY_PCT = 2.1;
const FIELDS = ['gross', 'refunds', 'goodwill', 'credits', 'fee', 'gateway', 'net'];
const r2 = (n) => Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;
const gatewayFee = (paidOnline) => r2((Math.max(0, paidOnline) * RAZORPAY_PCT) / 100);

// ── Indian calendar days ──
const IST = 5.5 * 3600 * 1000;
const isoOf = (d) => new Date(new Date(d).getTime() + IST).toISOString().slice(0, 10);
const dayStart = (iso) => new Date(`${iso}T00:00:00.000+05:30`);
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const dayEnd = (iso) => dayStart(addDays(iso, 1));      // exclusive

const chargedPct = (t) => r2(Math.max(0, (t?.feePct ?? MIN_FEE_PCT) - (t?.discountPct || 0)));
const zero = () => Object.fromEntries(FIELDS.map((f) => [f, 0]));
const withNet = (a) => ({ ...a, net: r2(a.gross + a.refunds + a.goodwill + a.credits + a.fee + a.gateway) });
const add = (a, b) => Object.fromEntries(FIELDS.map((f) => [f, r2((a[f] || 0) + (b[f] || 0))]));
const minus = (a, b) => Object.fromEntries(FIELDS.map((f) => [f, r2((a[f] || 0) - (b[f] || 0))]));

/** A cancelled order whose money has not gone back to the customer. It is owed to them, so no store is paid for it. */
const isUnrefundedCancel = (o) => o.orderStatus === 'cancelled' && r2((o.pricing?.total || 0) - (o.pricing?.refundedAmount || 0)) > 0;

/** What an order should be settled at in total, given its state now. */
function orderAmounts(order, feePct) {
  const p = order.pricing || {};
  if (order.orderStatus !== 'delivered' && (order.orderStatus !== 'cancelled' || isUnrefundedCancel(order))) return zero();
  const own = p.platformFee || 0;                         // Eptomart's checkout fee
  const gross = Math.max(0, r2((p.total || 0) - own));
  const refunds = r2(Math.min(gross, p.refundedAmount || 0));
  const paidOnline = order.razorpayPaymentId ? (p.total || 0) - (p.walletApplied || 0) : 0;
  return withNet({
    gross, refunds: -refunds, goodwill: -r2(order.rating?.creditGiven || 0), credits: 0,
    fee: -r2(((gross - refunds) * feePct) / 100), gateway: -gatewayFee(paidOnline),
  });
}

/** When the order was delivered / cancelled. */
const finishedAt = (o) => new Date([...(o.timeline || [])].reverse().find((t) => t.status === o.orderStatus)?.at || o.updatedAt || o.createdAt);

const DONE = { paymentStatus: 'paid', isDemoOrder: { $ne: true }, orderStatus: { $in: ['delivered', 'cancelled'] } };

/** Everything to book for a store up to `until`. Nothing is written. */
async function buildLines(storeId, terms, state, fromDate, until) {
  const pct = chargedPct(terms);
  const orders = await ExpressOrder.find({
    ...DONE, store: storeId, createdAt: { $gte: dayStart(state.startISO), $lt: until },
    // Only orders not settled yet, or changed since. The stamp is a shortcut; the earlier lines below decide.
    $expr: { $or: [
      { $ne: ['$settled.state', '$orderStatus'] },
      { $ne: ['$settled.refunded', { $ifNull: ['$pricing.refundedAmount', 0] }] },
      { $ne: ['$settled.goodwill', { $ifNull: ['$rating.creditGiven', 0] }] },
    ] },
  }).select('orderId orderStatus pricing rating razorpayPaymentId timeline createdAt updatedAt').sort({ createdAt: 1 }).lean();
  const ready = orders.filter((o) => finishedAt(o) < until);

  const earlier = new Map();
  if (ready.length) {
    const rows = await Settlement.aggregate([
      { $match: { 'lines.order': { $in: ready.map((o) => o._id) } } }, { $unwind: '$lines' },
      { $match: { 'lines.order': { $in: ready.map((o) => o._id) } } }, { $sort: { dateISO: 1 } },
      { $group: { _id: '$lines.order', feePct: { $first: '$lines.feePct' }, ...Object.fromEntries(FIELDS.map((f) => [f, { $sum: `$lines.${f}` }])) } },
    ]);
    rows.forEach((r) => earlier.set(String(r._id), r));
  }

  const lines = [];
  for (const o of ready) {
    const before = earlier.get(String(o._id));
    const feePct = before?.feePct ?? pct;                 // a later change of terms never re-prices a settled order
    const diff = minus(orderAmounts(o, feePct), before || zero());
    if (FIELDS.every((f) => !diff[f])) continue;
    lines.push({ kind: before ? 'adjustment' : 'order', order: o._id, orderId: o.orderId, state: o.orderStatus, feePct,
      note: before ? 'Changed after it was settled' : undefined, ...diff });
  }

  const given = await ExpressWallet.aggregate([
    { $match: { transactions: { $elemMatch: { category: 'owner_credit', store: storeId, at: { $gte: fromDate, $lt: until } } } } },
    { $unwind: '$transactions' }, { $replaceRoot: { newRoot: '$transactions' } },
    { $match: { category: 'owner_credit', store: storeId, at: { $gte: fromDate, $lt: until } } }, { $sort: { at: 1 } },
  ]);
  for (const t of given) lines.push({ kind: 'owner_credit', note: t.note, ...withNet({ ...zero(), credits: -r2(t.amount) }) });
  return { lines, orders: ready };
}

const stamp = (orders) => (orders.length ? ExpressOrder.bulkWrite(orders.map((o) => ({ updateOne: {
  filter: { _id: o._id }, timestamps: false,
  update: { $set: { settled: { state: o.orderStatus, refunded: o.pricing?.refundedAmount || 0, goodwill: o.rating?.creditGiven || 0 } } },
} }))) : null);

async function closeStoreDay(storeId, dateISO, state) {
  if (await Settlement.exists({ store: storeId, dateISO })) return null;
  const terms = await Commission.findOne({ store: storeId }).lean();
  const [{ lines, orders }, last] = await Promise.all([
    buildLines(storeId, terms, state, dayStart(dateISO), dayEnd(dateISO)),
    Settlement.findOne({ store: storeId, dateISO: { $lt: dateISO } }).sort({ dateISO: -1 }).select('carryForward').lean(),
  ]);
  let doc = null;
  if (lines.length) {
    const totals = lines.reduce(add, zero());
    const broughtForward = r2(last?.carryForward || 0);
    const due = r2(totals.net + broughtForward);
    try {
      doc = await Settlement.create({
        store: storeId, dateISO, lines, totals, orderCount: lines.filter((l) => l.kind === 'order').length,
        feePct: terms?.feePct ?? MIN_FEE_PCT, discountPct: terms?.discountPct || 0,
        broughtForward, payable: Math.max(0, due), carryForward: Math.min(0, due), status: due > 0 ? 'pending' : 'nothing_due',
      });
    } catch (e) {
      if (e.code === 11000) return null;                  // another server closed this day first
      throw e;
    }
  }
  await stamp(orders);
  return doc;
}

async function getState(now = new Date()) {
  return State.findOneAndUpdate({ key: 'default' }, { $setOnInsert: { startISO: isoOf(now) } }, { upsert: true, new: true }).lean();
}

/** Close every finished day that is still open, oldest first (also catches up after downtime). Safe to call any time. */
let running = false;
async function closeDueDays(now = new Date()) {
  if (running) return 0;
  running = true;
  try {
    await Settlement.init();                              // the unique index must exist before the first statement
    const state = await getState(now);
    const yesterday = addDays(isoOf(now), -1);
    let day = state.lastClosedISO ? addDays(state.lastClosedISO, 1) : state.startISO;
    let made = 0;
    for (; day <= yesterday; day = addDays(day, 1)) {
      const stores = await ExpressStore.find({}).select('_id').lean();   // archived stores can still be owed money
      for (const s of stores) if (await closeStoreDay(s._id, day, state)) made++;
      await State.updateOne({ key: 'default' }, { $max: { lastClosedISO: day } });
    }
    return made;
  } finally { running = false; }
}

/** Live view of a store's still-open day(s). */
async function openDay(storeId, state, now = new Date()) {
  const from = dayStart(state.lastClosedISO ? addDays(state.lastClosedISO, 1) : state.startISO);
  const terms = await Commission.findOne({ store: storeId }).lean();
  const { lines } = await buildLines(storeId, terms, state, from, new Date(now.getTime() + 1));
  return { totals: lines.reduce(add, zero()), orderCount: lines.filter((l) => l.kind === 'order').length };
}

module.exports = { closeDueDays, openDay, getState, orderAmounts, isUnrefundedCancel, chargedPct, gatewayFee, isoOf, r2, DONE, dayStart, MIN_FEE_PCT, RAZORPAY_PCT };
