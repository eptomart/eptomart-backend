// Minimum order value by distance, set per store
const test = require('node:test'); const assert = require('node:assert/strict');
const { fakeRes } = require('./helpers');
const { minOrderForDistance } = require('../../src/services/expressPricingService');
const Store = require('../../src/models/ExpressStore');
require('../../src/models/ExpressAuditLog').create = async () => ({});
const owner = require('../../src/controllers/expressOwnerController');
const store = (minOrderTiers) => ({ deliveryFeeConfig: { minOrderTiers } });

test('MO-01 first row covering the distance wins; beyond the last row the last amount applies; none = no minimum', () => {
  const s = store([{ maxDistanceKm: 2, minOrderValue: 250 }, { maxDistanceKm: 1, minOrderValue: 150 }]);
  assert.equal(minOrderForDistance(0, s), 150); assert.equal(minOrderForDistance(1, s), 150);
  assert.equal(minOrderForDistance(1.01, s), 250); assert.equal(minOrderForDistance(9, s), 250);
  assert.equal(minOrderForDistance(1, store([])), 0); assert.equal(minOrderForDistance(1, {}), 0); assert.equal(minOrderForDistance(1, null), 0);
});
test('MO-02 owner saves rows for their OWN store: sorted, validated, clearable', async () => {
  let asked; const doc = new Store({ name: 'S', code: 'S', location: { lat: 1, lng: 1 } }); doc.save = async () => doc;
  Store.findById = async (id) => { asked = id; return doc; };
  const put = async (minOrderTiers) => { const r = fakeRes(); await owner.updateMyDeliveryFee({ manager: { store: 'S1', name: 'o' }, body: { storeId: 'OTHER', minOrderTiers } }, r); return r; };
  assert.equal((await put([{ maxDistanceKm: 2, minOrderValue: 250 }, { maxDistanceKm: 1, minOrderValue: 150 }])).statusCode, 200);
  assert.equal(asked, 'S1');
  const rows = () => doc.toObject().deliveryFeeConfig.minOrderTiers;
  assert.deepEqual(rows(), [{ maxDistanceKm: 1, minOrderValue: 150 }, { maxDistanceKm: 2, minOrderValue: 250 }]);
  for (const bad of ['x', [{ maxDistanceKm: 0, minOrderValue: 5 }], [{ maxDistanceKm: 1, minOrderValue: 0 }], [{ maxDistanceKm: 1 }], [{ maxDistanceKm: 1, minOrderValue: 5 }, { maxDistanceKm: 1, minOrderValue: 9 }]])
    assert.equal((await put(bad)).statusCode, 400);
  assert.equal(rows().length, 2);                                   // a rejected save changes nothing
  assert.equal((await put(undefined)).statusCode, 200); assert.equal(rows().length, 2);   // older screens that don't send rows keep them
  await put([]); assert.equal(rows().length, 0);
});
