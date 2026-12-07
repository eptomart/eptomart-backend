// Koyambedu Express store: price-review notification (Koyambedu Daily price vs Express price)
const test = require('node:test'); const assert = require('node:assert/strict');
const { fakeRes, chain } = require('./helpers');
const { clear } = require('../../src/utils/ttlCache');
const Store = require('../../src/models/ExpressStore'); const SP = require('../../src/models/ExpressStoreProduct');
const EP = require('../../src/models/ExpressProduct'); const OL = require('../../src/models/ExpressOnlineListing');
const owner = require('../../src/controllers/expressOwnerController');
process.env.NODE_ENV = 'test-mode-check';
const req = (body = {}) => ({ body, manager: { store: 'S1', name: 'O' } });

const stub = (alwaysInStock, reviewed) => {
  clear('express:ais:'); Store.findById = () => chain({ alwaysInStock });
  SP.find = () => chain([{ product: 'P1', reviewedDailyPrice: reviewed }, { product: 'P2', reviewedDailyPrice: 40 }]);
  EP.find = () => chain([
    { _id: 'P1', name: 'Tomato', unit: 'kg', koyambeduProduct: { name: 'Tomato', currentPrice: 30, unit: 'kg' } },
    { _id: 'P2', name: 'Onion', unit: 'kg', koyambeduProduct: { name: 'Onion', currentPrice: 40, unit: 'kg' } },
    { _id: 'P3', name: 'Rose', unit: 'string', koyambeduProduct: { name: 'Rose', currentPrice: 20, unit: 'kg' } },   // different unit → skipped
  ]);
  OL.find = () => chain([{ product: 'P1', price: 28 }, { product: 'P2', price: 45 }]);
};
test('PR-01 other stores get no price review', async () => {
  stub(false, null); const r = fakeRes(); await owner.getPriceReview(req(), r);
  assert.equal(r.body.enabled, false); assert.equal(r.body.count, 0);
});
test('PR-02 Daily price changed since last review → flagged (below-Daily warning); unchanged → not; other units skipped', async () => {
  stub(true, 25); const r = fakeRes(); await owner.getPriceReview(req(), r);
  assert.equal(r.body.enabled, true); assert.equal(r.body.items.length, 2);
  const t = r.body.items.find(i => i.name === 'Tomato'), o = r.body.items.find(i => i.name === 'Onion');
  assert.equal(t.needsReview, true); assert.equal(t.belowDaily, true); assert.equal(t.diff, -2);
  assert.equal(o.needsReview, false); assert.equal(r.body.count, 1);
});
test('PR-03 acknowledging stores the Daily price seen and clears the notification', async () => {
  stub(true, 25); const sets = []; SP.updateOne = async (f, u) => { sets.push([f.product, u.$set.reviewedDailyPrice]); return {}; };
  const r = fakeRes(); await owner.ackPriceReview(req({ productIds: ['P1'] }), r);
  assert.equal(r.body.acknowledged, 1); assert.deepEqual(sets, [['P1', 30]]);
});
