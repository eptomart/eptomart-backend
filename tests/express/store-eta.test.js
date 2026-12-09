// Per-store delivery time tiers (owner/admin set) override the platform default
const test = require('node:test'); const assert = require('node:assert/strict');
const { computeDeliveryEta } = require('../../src/services/expressPricingService');
const cfg = { deliveryTimeTiers: [{ maxDistanceKm: 4, etaMinutes: 30 }, { maxDistanceKm: 10, etaMinutes: 45 }] };
test('ETA-01 no store tiers → platform default', () => { assert.equal(computeDeliveryEta(3, cfg, { deliveryFeeConfig: { deliveryTimeTiers: [] } }), 30); assert.equal(computeDeliveryEta(3, cfg), 30); });
test('ETA-02 store tiers win, unsorted input ok, beyond last tier → last', () => {
  const s = { deliveryFeeConfig: { deliveryTimeTiers: [{ maxDistanceKm: 6, etaMinutes: 40 }, { maxDistanceKm: 2, etaMinutes: 15 }] } };
  assert.equal(computeDeliveryEta(1.5, cfg, s), 15); assert.equal(computeDeliveryEta(5, cfg, s), 40); assert.equal(computeDeliveryEta(9, cfg, s), 40);
});
