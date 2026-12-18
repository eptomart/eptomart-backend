const test = require('node:test'); const assert = require('node:assert/strict');
const { fakeRes, chain } = require('./helpers');
const Coupon = require('../../src/models/EptoFreshCoupon');
const c = require('../../src/controllers/couponAdminController');

test('CA-01 filters: state / source / platform build the expected query', () => {
  const f = c.buildFilter({ state: 'expired', source: 'santa', platform: 'express', q: 'SAN.TA' });
  assert.ok(f.validTo.$lt instanceof Date); assert.ok(f.source instanceof RegExp); assert.equal(f.platformRestriction, 'express');
  assert.ok(f.$and[0].$or[0].code.test('xSAN.TAx') && !f.$and[0].$or[0].code.test('SANxTA'));   // regex chars escaped
  assert.deepEqual(c.buildFilter({}), {});
  assert.equal(c.buildFilter({ state: 'unused' }).usedCount.$lte, 0);
});
test('CA-02 bulk delete: by ids, by filter; refuses an empty filter unless "all" is confirmed', async () => {
  let q; Coupon.deleteMany = async (x) => { q = x; return { deletedCount: 3 }; };
  let r = fakeRes(); await c.bulkDelete({ body: { ids: ['0'.repeat(24), 'bad'] } }, r);
  assert.equal(r.body.deleted, 3); assert.equal(q._id.$in.length, 1);   // invalid id dropped
  r = fakeRes(); await c.bulkDelete({ body: { filter: {} } }, r); assert.equal(r.statusCode, 400);
  r = fakeRes(); await c.bulkDelete({ body: { filter: { state: 'expired' } } }, r); assert.equal(r.body.deleted, 3); assert.ok(q.validTo.$lt);
  r = fakeRes(); await c.bulkDelete({ body: { filter: {}, all: true } }, r); assert.equal(r.body.success, true);
  r = fakeRes(); await c.bulkDelete({ body: {} }, r); assert.equal(r.statusCode, 400);
});
test('CA-03 redemptions: one row per order across verticals, cancelled hidden by default, name/phone search', async () => {
  const mk = (platformDocs) => ({ find: (cond) => { mk.last = cond; return chain(platformDocs); } });
  const E = require('../../src/models/ExpressOrder'); const K = require('../../src/models/KoyambeduOrder');
  const F = require('../../src/models/FruitBasketOrder'); const P = require('../../src/models/EptoFreshOrder');
  E.find = (cond) => { E.cond = cond; return chain([{ orderId: 'EX-1', orderStatus: 'delivered', pricing: { couponCode: 'SANTA-1', couponDiscount: 50, total: 300 }, buyer: { name: 'Anu', phone: '999' }, createdAt: new Date('2026-12-20') }]); };
  K.find = () => chain([{ orderId: 'KB-1', orderStatus: 'confirmed', pricing: { couponCode: 'SANTA-1', discount: 25, total: 900 }, buyer: { name: 'Ravi', phone: '888' }, createdAt: new Date('2026-12-19') }]);
  F.find = () => chain([]); P.find = () => chain([]);
  let r = fakeRes(); await c.redemptions({ query: { code: 'santa-1' } }, r);
  assert.equal(r.body.count, 2); assert.equal(r.body.totalDiscount, 75); assert.equal(r.body.redemptions[0].platform, 'express');
  assert.deepEqual(E.cond['orderStatus'], { $nin: ['cancelled', 'payment_pending', 'failed', 'pending_payment'] });
  r = fakeRes(); await c.redemptions({ query: { code: 'santa-1', q: '888' } }, r); assert.equal(r.body.count, 1); assert.equal(r.body.redemptions[0].customer, 'Ravi');
});
