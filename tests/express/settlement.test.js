// Daily store accounts. The rules (ST-01…) need no database. The end-to-end part (ST-1x) runs against a real MongoDB when
// SETTLEMENT_TEST_MONGO is set to a throwaway server, e.g. mongodb://127.0.0.1:27017 — it only touches its own temporary database.
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { fakeRes } = require('./helpers');
const svc = require('../../src/services/expressSettlementService');

const order = (over = {}, pricing = {}) => ({ orderStatus: 'delivered', razorpayPaymentId: 'pay_1', pricing: { total: 1075, platformFee: 75, walletApplied: 0, refundedAmount: 0, ...pricing }, ...over });

test('ST-01 delivered order: 10% of the order value and ₹2.10 per ₹100 paid online; the checkout fee is not the store\'s', () => {
  assert.deepEqual(svc.orderAmounts(order(), 10), { gross: 1000, refunds: -0, goodwill: -0, credits: 0, fee: -100, gateway: -22.58, net: 877.42 });
});
test('ST-02 refunds for declined items and freshness credits come out of the store; no fee on what was not supplied', () => {
  const a = svc.orderAmounts(order({ rating: { creditGiven: 20 } }, { refundedAmount: 200 }), 8);
  assert.equal(a.refunds, -200); assert.equal(a.goodwill, -20); assert.equal(a.fee, -64); assert.equal(a.net, 1000 - 200 - 20 - 64 - 22.58);
});
test('ST-03 Razorpay is charged only on the part paid online', () => {
  assert.equal(svc.orderAmounts(order({}, { walletApplied: 975 }), 10).gateway, -2.1);
  assert.equal(svc.orderAmounts(order({ razorpayPaymentId: undefined }, { walletApplied: 1075 }), 10).gateway, -0);
});
test('ST-04 fully declined order: only the Razorpay charge is left; cancelled without a refund: nothing', () => {
  assert.equal(svc.orderAmounts(order({ orderStatus: 'cancelled' }, { refundedAmount: 1075 }), 10).net, -22.58);
  assert.equal(svc.orderAmounts(order({ orderStatus: 'cancelled' }), 10).net, 0);
  assert.equal(svc.orderAmounts(order({ orderStatus: 'packed' }), 10).net, 0);
});
test('ST-05 fee terms: 10% unless changed, discount in percentage points', () => {
  assert.equal(svc.chargedPct(null), 10); assert.equal(svc.chargedPct({ feePct: 12, discountPct: 2.5 }), 9.5);
});

const URL = process.env.SETTLEMENT_TEST_MONGO;
test('ST-10 end to end on MongoDB', { skip: !URL && 'SETTLEMENT_TEST_MONGO not set' }, async (t) => {
  const M = (n) => require(`../../src/models/${n}`);
  const [Order, Store, Wallet, Settlement, Commission, State] = ['ExpressOrder', 'ExpressStore', 'ExpressWallet', 'ExpressSettlement', 'ExpressCommission', 'ExpressSettlementState'].map(M);
  const ctrl = require('../../src/controllers/expressSettlementController');
  await mongoose.connect(URL, { dbName: `settlement_test_${process.pid}` });
  t.after(async () => { await mongoose.connection.dropDatabase(); await mongoose.disconnect(); });
  const id = () => new mongoose.Types.ObjectId();
  const [A, B] = await Store.create([{ name: 'A', code: 'A', location: { lat: 1, lng: 1 } }, { name: 'B', code: 'B', location: { lat: 1, lng: 1 } }]);
  const at = (d, h = 12) => new Date(`2026-12-${d}T${String(h).padStart(2, '0')}:00:00+05:30`);
  const mk = (store, orderId, placed, status, doneAt, pricing = {}, over = {}) => Order.create({ orderId, buyer: id(), store: store._id, paymentStatus: 'paid', orderStatus: status, razorpayPaymentId: 'p', createdAt: placed,
    pricing: { total: 1075, platformFee: 75, ...pricing }, timeline: [{ status, at: doneAt }], ...over });
  const day = (store, d) => Settlement.findOne({ store: store._id, dateISO: `2026-12-${d}` }).lean();
  await State.create({ startISO: '2026-12-10' });
  await Commission.create({ store: B._id, feePct: 10, discountPct: 4 });

  const o1 = await mk(A, 'E1', at(10), 'delivered', at(10));
  await mk(A, 'E2', at(10), 'delivered', at(11, 0));                                   // just after midnight → next day
  await mk(A, 'OLD', at('09'), 'delivered', at(10));                                   // placed before the start
  await mk(A, 'DEMO', at(10), 'delivered', at(10), {}, { isDemoOrder: true });
  await mk(A, 'HELD', at(10), 'cancelled', at(10));                                    // cancelled, customer not refunded
  await mk(A, 'OPEN', at(10), 'packed', at(10));
  await mk(B, 'E3', at(10), 'cancelled', at(10), { refundedAmount: 1075 });            // all items declined
  await Wallet.create({ user: id(), transactions: [{ type: 'credit', category: 'owner_credit', amount: 50, store: B._id, at: at(10) }, { type: 'credit', category: 'admin_credit', amount: 500, at: at(10) }] });

  await svc.closeDueDays(at(11, 1));
  let s = await day(A, 10);
  assert.deepEqual(s.lines.map((l) => l.orderId), ['E1']); assert.equal(s.payable, 877.42); assert.equal(s.status, 'pending');
  s = await day(B, 10);
  assert.equal(s.payable, 0); assert.equal(s.carryForward, -72.58); assert.equal(s.totals.credits, -50); assert.equal(s.status, 'nothing_due');

  // Running again, or on a second server at the same time, changes nothing
  await State.updateOne({}, { lastClosedISO: null });
  await svc.closeDueDays(at(11, 1)); assert.equal(await Settlement.countDocuments(), 2);

  // Next day: a late freshness credit on E1; changed terms do not re-price it. B's debt is taken from its payout.
  await Commission.create({ store: A._id, feePct: 10, discountPct: 5 });
  await Order.updateOne({ _id: o1._id }, { 'rating.creditGiven': 30 });
  await mk(B, 'E4', at(11), 'delivered', at(11));
  await svc.closeDueDays(at(12, 1));
  s = await day(A, 11);
  const line = (n) => s.lines.find((l) => l.orderId === n);
  assert.equal(line('E1').kind, 'adjustment'); assert.equal(line('E1').net, -30); assert.equal(line('E1').feePct, 10);
  assert.equal(line('E2').fee, -50); assert.equal(s.orderCount, 1);
  s = await day(B, 11);
  assert.equal(s.totals.net, 917.42); assert.equal(s.broughtForward, -72.58); assert.equal(s.payable, 844.84);

  // Crash between saving the statement and stamping the orders: the earlier lines still stop a second payment
  await Order.updateMany({}, { $unset: { settled: 1 } });
  await svc.closeDueDays(at(13, 1)); assert.equal(await Settlement.countDocuments(), 4);

  // Settled, then cancelled by admin without a refund → the money is taken back from the store
  await Order.updateOne({ orderId: 'E4' }, { orderStatus: 'cancelled', $push: { timeline: { status: 'cancelled', at: at(13) } } });
  // Server down for days: every missed day is caught up
  await mk(A, 'E5', at(15), 'delivered', at(15));
  await svc.closeDueDays(at(17, 1));
  assert.equal((await day(B, 13)).carryForward, -917.42); assert.equal((await day(A, 15)).orderCount, 1);
  assert.equal((await State.findOne()).lastClosedISO, '2026-12-16');

  // Controllers
  const call = async (fn, req) => { const r = fakeRes(); await fn({ query: {}, params: {}, body: {}, user: { name: 'SA' }, ...req }, r); return r; };
  const o = (await call(ctrl.overview)).body;
  assert.equal(o.held.length, 2); assert.equal(o.rows.find((r) => r.name === 'A').chargedPct, 5); assert.equal(o.rows.find((r) => r.name === 'B').carryForward, -917.42);
  const pay = { params: { id: String((await day(A, 10))._id) }, body: { reference: 'UTR1' } };
  assert.equal((await call(ctrl.markPaid, { ...pay, body: {} })).statusCode, 400);
  assert.equal((await call(ctrl.markPaid, pay)).body.settlement.status, 'paid');
  assert.equal((await call(ctrl.markPaid, pay)).statusCode, 409);
  assert.equal((await call(ctrl.markUnpaid, pay)).statusCode, 200); assert.equal((await day(A, 10)).status, 'pending');
  const terms = (body) => call(ctrl.setTerms, { params: { storeId: String(A._id) }, body });
  assert.equal((await terms({ feePct: 9, discountPct: 0 })).statusCode, 400); assert.equal((await terms({ feePct: 10, discountPct: 11 })).statusCode, 400);
  assert.equal((await terms({ feePct: 12, discountPct: 3 })).body.chargedPct, 9);
  assert.equal((await call(ctrl.setStart, { body: { startISO: '2026-12-01' } })).statusCode, 409);
  const mine = await call(ctrl.mine, { manager: { store: B._id } });
  assert.ok(mine.body.settlements.length >= 2 && mine.body.settlements.every((x) => String(x.store._id) === String(B._id)));
  assert.equal((await call(ctrl.mineOne, { ...pay, manager: { store: B._id } })).statusCode, 404);
});
