// Per-store delivery time tiers (owner/admin set) override the platform default
const test = require('node:test'); const assert = require('node:assert/strict');
const { computeDeliveryEta } = require('../../src/services/expressPricingService');
const cfg = { deliveryTimeTiers: [{ maxDistanceKm: 4, etaMinutes: 30 }, { maxDistanceKm: 10, etaMinutes: 45 }] };
test('ETA-01 no store tiers → platform default', () => { assert.equal(computeDeliveryEta(3, cfg, { deliveryFeeConfig: { deliveryTimeTiers: [] } }), 30); assert.equal(computeDeliveryEta(3, cfg), 30); });
test('ETA-02 store tiers win, unsorted input ok, beyond last tier → last', () => {
  const s = { deliveryFeeConfig: { deliveryTimeTiers: [{ maxDistanceKm: 6, etaMinutes: 40 }, { maxDistanceKm: 2, etaMinutes: 15 }] } };
  assert.equal(computeDeliveryEta(1.5, cfg, s), 15); assert.equal(computeDeliveryEta(5, cfg, s), 40); assert.equal(computeDeliveryEta(9, cfg, s), 40);
});

const { slotAlreadyStarted } = require('../../src/services/expressPricingService');
test('SL-01 a same-day window that has started is rejected; later/next-day/quick are fine', () => {
  const store = { deliverySlots: { windows: [{ label: '9:00 AM - 12:00 PM', startHour: 9, endHour: 12 }, { label: '3:00 PM - 6:00 PM', startHour: 15, endHour: 18 }] } };
  const now = new Date('2026-12-09T05:30:00Z');   // 11:00 AM IST
  const day = '2026-12-09';
  assert.equal(slotAlreadyStarted({ date: day, label: '9:00 AM - 12:00 PM' }, store, now), true);
  assert.equal(slotAlreadyStarted({ date: day, label: '3:00 PM - 6:00 PM' }, store, now), false);
  assert.equal(slotAlreadyStarted({ date: '2026-12-10', label: '9:00 AM - 12:00 PM', isNextDay: true }, store, now), false);
  assert.equal(slotAlreadyStarted({ date: day, label: 'Quick Delivery (~30 min)', isQuick: true }, store, now), false);
});
