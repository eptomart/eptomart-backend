// Main-shop delivery rule: pre-orders only (same-day OFF) for items outside any sub-store
const test = require('node:test'); const assert = require('node:assert/strict');
const { fakeRes, chain } = require('./helpers');
const Store = require('../../src/models/ExpressStore'); const SP = require('../../src/models/ExpressStoreProduct'); const Def = require('../../src/models/ExpressSubStore');
const svc = require('../../src/services/expressAvailability');
const avail = require('../../src/controllers/expressAvailabilityController');
const ID = (n) => String(n).padStart(24, '0');

test('MD-01 default is same-day; prebook/both honoured; days clamped', () => {
  assert.equal(svc.mainMeta(null).mode, 'same_day');
  assert.deepEqual(svc.mainMeta({ mainDelivery: { mode: 'prebook', minDays: 2, maxDays: 1 } }), { key: 'main', name: 'Main shop', mode: 'prebook', minDays: 2, maxDays: 2 });
  assert.equal(svc.mainMeta({ mainDelivery: { mode: 'nonsense' } }).mode, 'same_day');
});

test('MD-02 main shop pre-order: every plain line is prebook with the minimum days; groupMode carries it', async () => {
  const store = { mainDelivery: { mode: 'prebook', minDays: 2, maxDays: 5 }, subStores: { enabled: false } };
  const gm = await svc.lineGroups(ID(1), [ID(7), ID(8)], store);
  const g = svc.groupMode([gm.get(ID(7)), gm.get(ID(8))]);
  assert.deepEqual(g, { mode: 'prebook', minDays: 2, maxDays: 5 });
});

test('MD-03 same-day sub-store items are NOT held back by a pre-order main shop (own group)', async () => {
  const store = { mainDelivery: { mode: 'prebook', minDays: 2, maxDays: 5 }, subStores: { enabled: true, assignments: [{ subStore: ID(4), deliveryMode: 'same_day' }] } };
  SP.find = () => chain([{ product: ID(8), subStore: ID(4) }]);
  Def.find = () => chain([{ _id: ID(4), name: 'Dairy', isActive: true }]);
  const gm = await svc.lineGroups(ID(1), [ID(7), ID(8)], store);
  assert.equal(gm.get(ID(7)).key, 'main'); assert.equal(gm.get(ID(7)).mode, 'prebook');
  assert.equal(gm.get(ID(8)).key, 'sameday'); assert.equal(gm.get(ID(8)).mode, 'same_day');
});

test('MD-04 owner can set it; invalid mode rejected; admin switch updates every store', async () => {
  let r = fakeRes(); await avail.ownerSet({ manager: { store: ID(1) }, body: { mainDelivery: { mode: 'x' } } }, r); assert.equal(r.statusCode, 400);
  let upd; Store.updateOne = async (q, u) => { upd = u; return { matchedCount: 1 }; };
  Store.findById = () => chain({ mainDelivery: { mode: 'prebook', minDays: 2, maxDays: 4 }, subStores: {} });
  require('../../src/models/ExpressOnlineListing').find = () => chain([]); require('../../src/models/ExpressCategory').find = () => chain([]);
  r = fakeRes(); await avail.ownerSet({ manager: { store: ID(1) }, body: { mainDelivery: { mode: 'prebook', minDays: 2, maxDays: 4 } } }, r);
  assert.deepEqual(upd.$set.mainDelivery, { mode: 'prebook', minDays: 2, maxDays: 4 });
  let all; Store.updateMany = async (q, u) => { all = { q, u }; return {}; };
  Store.find = () => chain([{ mainDelivery: { mode: 'prebook', minDays: 2, maxDays: 4 } }]);
  require('../../src/models/ExpressSubStore').find = () => chain([]);
  r = fakeRes(); await avail.adminSet({ body: { mainDelivery: { mode: 'prebook', minDays: 3 } } }, r);
  assert.deepEqual(all.q, {}); assert.equal(all.u.$set.mainDelivery.minDays, 3);
});
