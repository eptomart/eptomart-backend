// Express experience extras: rating + goodwill credit, saved list validation, best coupon ordering
const test = require('node:test'); const assert = require('node:assert/strict');
const { fakeRes } = require('./helpers');
const Order = require('../../src/models/ExpressOrder'); const List = require('../../src/models/ExpressList');
const Coupon = require('../../src/models/EptoFreshCoupon'); const wallet = require('../../src/services/expressWalletService');
const c = require('../../src/controllers/expressExperienceController');
const ID = (n) => String(n).padStart(24, '0');
const user = { _id: ID(1) };
const mkOrder = (over = {}) => ({ _id: ID(5), orderId: 'EX-1', orderStatus: 'delivered', rating: {}, items: [
  { product: ID(11), status: 'active', lineTotal: 200 }, { product: ID(12), status: 'active', lineTotal: 100 }, { product: ID(13), status: 'declined', lineTotal: 900 }],
  async save() { this.saved = true; }, ...over });

test('XP-01 rating: only delivered, only once', async () => {
  let o = mkOrder({ orderStatus: 'packed' }); Order.findOne = async () => o;
  let r = fakeRes(); await c.rateOrder({ user, params: { orderId: 'x' }, body: {} }, r); assert.equal(r.statusCode, 400);
  o = mkOrder({ rating: { at: new Date() } }); r = fakeRes(); await c.rateOrder({ user, params: { orderId: 'x' }, body: {} }, r); assert.equal(r.statusCode, 409);
});
test('XP-02 unfresh items earn a capped goodwill credit; declined lines never count', async () => {
  const o = mkOrder(); Order.findOne = async () => o; const calls = []; wallet.credit = async (...a) => { calls.push(a); };
  const r = fakeRes(); await c.rateOrder({ user, params: { orderId: 'x' }, body: { delivery: 9, items: [{ product: ID(11), fresh: false }, { product: ID(13), fresh: false }, { product: ID(12), fresh: true }] } }, r);
  assert.equal(r.body.creditGiven, 20);           // 10% of ₹200 (the declined ₹900 line is ignored)
  assert.equal(calls[0][1], 20); assert.equal(calls[0][2], 'goodwill_credit');
  assert.equal(o.rating.delivery, 5); assert.ok(o.saved);
});
test('XP-03 all fresh → no credit', async () => {
  const o = mkOrder(); Order.findOne = async () => o; let n = 0; wallet.credit = async () => { n++; };
  const r = fakeRes(); await c.rateOrder({ user, params: { orderId: 'x' }, body: { delivery: 4, items: [{ product: ID(11), fresh: true }] } }, r);
  assert.equal(r.body.creditGiven, 0); assert.equal(n, 0);
});
test('XP-04 saved list needs a name; items cleaned', async () => {
  let r = fakeRes(); await c.saveList({ user, body: { name: ' ' }, params: {} }, r); assert.equal(r.statusCode, 400);
  let made; List.create = async (d) => (made = d);
  r = fakeRes(); await c.saveList({ user, params: {}, body: { name: 'Weekly', items: [{ product: ID(2), quantity: -3 }, { nope: 1 }], reminder: { enabled: true, dayOfWeek: 9, hour: 7 } } }, r);
  assert.equal(made.items.length, 1); assert.equal(made.items[0].quantity, 0.1); assert.equal(made.reminder.dayOfWeek, 6);
});
test('XP-05 best coupon: applicable first, biggest saving wins; first-order coupon skipped after an order', async () => {
  const base = { isActive: true, usedCount: 0, maxUsage: 5, discountType: 'flat', platformRestriction: 'all' };
  Coupon.find = () => ({ lean: async () => [
    { ...base, code: 'BIG', discountValue: 100, minOrderValue: 1000 }, { ...base, code: 'MID', discountValue: 50, minOrderValue: 200 },
    { ...base, code: 'WELCOME', discountValue: 90, minOrderValue: 0, firstOrderOnly: true }] });
  Order.exists = async () => true;
  const r = fakeRes(); await c.bestCoupon({ user, query: { subtotal: '300' } }, r);
  assert.equal(r.body.best.code, 'MID'); assert.equal(r.body.coupons.find(x => x.code === 'BIG').addMore, 700);
  assert.ok(!r.body.coupons.find(x => x.code === 'WELCOME'));
});
