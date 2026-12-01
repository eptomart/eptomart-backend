const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeRes, chain } = require('../express/helpers');
const Coupon = require('../../src/models/EptoFreshCoupon');
const rates = require('../../src/controllers/koyambeduRatesController');

test('WO-01 welcome offer endpoint returns the flagged active coupon', async () => {
  Coupon.findOne = () => chain({ code: 'WELCOME50', description: 'First order', discountType: 'flat', discountValue: 50, minOrderValue: 299, maxUsage: 100, usedCount: 3, validTo: new Date() });
  const r = fakeRes(); await rates.welcomeOffer({}, r);
  assert.equal(r.body.offer.code, 'WELCOME50'); assert.equal(r.body.offer.value, 50); assert.equal(r.body.offer.minOrder, 299);
});
test('WO-02 no coupon or used up → offer null (banner hides)', async () => {
  Coupon.findOne = () => chain(null);
  let r = fakeRes(); await rates.welcomeOffer({}, r); assert.equal(r.body.offer, null);
  Coupon.findOne = () => chain({ code: 'X', discountType: 'flat', discountValue: 1, maxUsage: 5, usedCount: 5 });
  r = fakeRes(); await rates.welcomeOffer({}, r); assert.equal(r.body.offer, null);
});
test('WO-03 coupon model has first-order + welcome flags', () => {
  assert.ok(Coupon.schema.path('firstOrderOnly')); assert.ok(Coupon.schema.path('isWelcomeOffer'));
});
test('WO-04 public rates route + controller load', () => {
  assert.equal(typeof rates.publicRates, 'function'); assert.ok(require('../../src/routes/koyambedu'));
});
