const test = require('node:test');
const assert = require('node:assert/strict');
const { offerStatuses } = require('../../src/utils/koyambeduFeeDiscount');
const cfg = { freeDelivery: { enabled: true, minOrder: 0, percent: 100, maxKm: 0 }, freePlatform: { enabled: false } };

test('FO-01 free delivery is not offered 350 km away when no radius is set (defaults to 30 km)', () => {
  assert.equal(offerStatuses(cfg, 1000, 350, {}).length, 0);
  assert.equal(offerStatuses(cfg, 1000, 12, {}).length, 1);
});
test('FO-02 hub radius and offer radius still win; blank hub value falls back', () => {
  assert.equal(offerStatuses(cfg, 1000, 40, { freeDeliveryKm: 50 }).length, 1);
  assert.equal(offerStatuses({ ...cfg, freeDelivery: { ...cfg.freeDelivery, maxKm: 10 } }, 1000, 12, { freeDeliveryKm: null }).length, 0);
  assert.equal(offerStatuses(cfg, 1000, 40, { freeDeliveryKm: 0 }).length, 1);   // explicit 0 at a hub = no limit
});
