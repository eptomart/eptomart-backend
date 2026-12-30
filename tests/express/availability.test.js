// On/off switches + separate-checkout grouping
const test = require('node:test'); const assert = require('node:assert/strict');
const { fakeRes, chain } = require('./helpers');
const Store = require('../../src/models/ExpressStore'); const SP = require('../../src/models/ExpressStoreProduct');
const Def = require('../../src/models/ExpressSubStore'); const Cat = require('../../src/models/ExpressCategory');
const svc = require('../../src/services/expressAvailability'); const c = require('../../src/controllers/expressAvailabilityController');
const ID = (n) => String(n).padStart(24, '0');

test('AV-01 lines group by sub-store only when it checks out separately (store override beats default)', async () => {
  Store.findById = () => chain({ subStores: { enabled: true, assignments: [{ subStore: ID(1), separateCheckout: null }, { subStore: ID(2), separateCheckout: false }, { subStore: ID(3), separateCheckout: true }] } });
  SP.find = () => chain([{ product: ID(11), subStore: ID(1) }, { product: ID(12), subStore: ID(2) }, { product: ID(13), subStore: ID(3) }]);
  Def.find = () => chain([{ _id: ID(1), name: 'Flowers', separateCheckout: true }, { _id: ID(2), name: 'Dairy', separateCheckout: true }, { _id: ID(3), name: 'Gifts', separateCheckout: false }]);
  const m = await svc.lineGroups(ID(9), [ID(10), ID(11), ID(12), ID(13)]);
  assert.equal(m.get(ID(10)).key, 'main');            // main shop
  assert.equal(m.get(ID(11)).key, ID(1));             // default true, no override → separate
  assert.equal(m.get(ID(12)).key, 'main');            // store said false → stays with main
  assert.equal(m.get(ID(13)).key, ID(3));             // store said true → separate
});
test('AV-02 feature off → everything is one group', async () => {
  Store.findById = () => chain({ subStores: { enabled: false } });
  const m = await svc.lineGroups(ID(9), [ID(11)]); assert.equal(m.get(ID(11)).key, 'main');
});
test('AV-03 owner cannot switch on what Super Admin turned off', async () => {
  Cat.exists = async () => ({ _id: 1 }); let r = fakeRes();
  await c.ownerSet({ manager: { store: ID(9), name: 'o' }, body: { category: { name: 'Flowers', visible: true } } }, r); assert.equal(r.statusCode, 403);
  Def.exists = async () => ({ _id: 1 }); r = fakeRes();
  await c.ownerSet({ manager: { store: ID(9), name: 'o' }, body: { subStore: { id: ID(2), visible: true } } }, r); assert.equal(r.statusCode, 403);
});
test('AV-04 owner can switch OFF a category (adds to hidden list) and nothing-to-change is rejected', async () => {
  let upd; Store.updateOne = async (q, u) => { upd = u; return { matchedCount: 1 }; };
  Store.findById = () => chain({ shopLayout: { hiddenCategories: ['Flowers'] }, subStores: { enabled: false } });
  const ids = require('../../src/models/ExpressOnlineListing'); ids.find = () => chain([]); Cat.find = () => chain([]);
  const Reason = require('../../src/models/ExpressClosureReason'); Reason.findOne = () => chain({ _id: ID(5), text: 'Closed today for a holiday' });
  let r = fakeRes(); await c.ownerSet({ manager: { store: ID(9), name: 'o' }, body: { category: { name: 'Flowers', visible: false } } }, r);
  assert.equal(r.statusCode, 400);   // a reason is required
  r = fakeRes(); await c.ownerSet({ manager: { store: ID(9), name: 'o' }, body: { category: { name: 'Flowers', visible: false }, reason: ID(5) } }, r);
  assert.deepEqual(upd, { $push: { closures: { kind: 'category', key: 'Flowers', reason: 'Closed today for a holiday', at: upd.$push.closures.at, by: 'o' } } });
  r = fakeRes(); await c.ownerSet({ manager: { store: ID(9), name: 'o' }, body: {} }, r); assert.equal(r.statusCode, 400);
});
test('AV-05 the all-stores switches are gone: admin set is refused and changes nothing', async () => {
  const boom = async () => { throw new Error('must not write'); };
  Def.findByIdAndUpdate = boom; Cat.updateOne = boom; Store.updateMany = boom;
  for (const body of [{ subStore: { id: ID(2), isActive: false } }, { category: { name: 'Flowers', isActive: false }, reason: ID(5) }, { mainDelivery: { mode: 'prebook' } }]) {
    const r = fakeRes(); await c.adminSet({ body }, r); assert.equal(r.statusCode, 410);
  }
  const { _cleanDef } = require('../../src/controllers/expressSubStoreController');
  assert.equal('isActive' in _cleanDef({ isActive: false, name: 'x' }, true).o, false);   // nor through the sub-store form
});
test('AV-08 old all-stores switch-offs move to the stores before the shared flag is cleared', async () => {
  const calls = [];
  Cat.find = () => chain([{ _id: ID(1), name: 'Cut Fruits (500g)', offReason: 'Holiday' }]); Def.find = () => chain([{ _id: ID(2), name: 'Flowers', offReason: null }]);
  Store.updateMany = async (q, u) => { calls.push(['store', q, u]); return {}; };
  Cat.updateOne = async (q, u) => { calls.push(['cat', q, u]); }; Def.updateOne = async (q, u) => { calls.push(['def', q, u]); };
  assert.deepEqual(await svc.moveGlobalOffsToStores(), { categories: 1, subStores: 1 });
  assert.deepEqual(calls.map(x => x[0]), ['store', 'cat', 'store', 'def']);
  assert.equal(calls[0][2].$push['shopLayout.hiddenCategories'], 'Cut Fruits (500g)'); assert.equal(calls[0][2].$push.closures.reason, 'Holiday');
  assert.equal(calls[1][2].$set.isActive, true); assert.equal(calls[3][2].$set.isActive, true);
  assert.ok(svc.nameRx('Cut Fruits (500g)').test('cut fruits (500G)')); assert.ok(!svc.nameRx('Fruits').test('Cut Fruits'));
});

test('AV-06 pre-book sub-store is always its own checkout and carries its date window', async () => {
  Store.findById = () => chain({ subStores: { enabled: true, assignments: [{ subStore: ID(1), separateCheckout: false, deliveryMode: 'prebook', prebookMinDays: 2, prebookMaxDays: 5 }] } });
  SP.find = () => chain([{ product: ID(11), subStore: ID(1) }]);
  Def.find = () => chain([{ _id: ID(1), name: 'Flowers', separateCheckout: false }]);
  const m = await svc.lineGroups(ID(9), [ID(11)]);
  assert.equal(m.get(ID(11)).key, ID(1)); assert.equal(m.get(ID(11)).mode, 'prebook'); assert.equal(m.get(ID(11)).minDays, 2); assert.equal(m.get(ID(11)).maxDays, 5);
});
test('AV-07 pre-book slot validation: future window only, never quick/today', () => {
  const { validPrebookSlot } = require('../../src/controllers/expressCustomerController');
  const now = new Date('2026-12-17T06:00:00Z');   // 11:30 IST on the 17th
  const meta = { minDays: 1, maxDays: 3 };
  assert.equal(validPrebookSlot({ date: '2026-12-18', label: '9:00 AM - 12:00 PM' }, meta, now), true);
  assert.equal(validPrebookSlot({ date: '2026-12-20', label: 'x' }, meta, now), true);
  assert.equal(validPrebookSlot({ date: '2026-12-17', label: 'x' }, meta, now), false);   // today
  assert.equal(validPrebookSlot({ date: '2026-12-21', label: 'x' }, meta, now), false);   // too far
  assert.equal(validPrebookSlot({ date: '2026-12-18', label: 'Quick Delivery (~30 min)', isQuick: true }, meta, now), false);
  assert.equal(validPrebookSlot(null, meta, now), false);
});

test('AV-08 effective group mode: same-day line wins; all-both widens; prebook stays prebook', () => {
  const { groupMode } = svc;
  assert.equal(groupMode([{ mode: 'same_day' }, { mode: 'both', minDays: 1, maxDays: 5 }]).mode, 'same_day');
  const b = groupMode([{ mode: 'both', minDays: 1, maxDays: 7 }, { mode: 'both', minDays: 2, maxDays: 5 }]);
  assert.deepEqual([b.mode, b.minDays, b.maxDays], ['both', 2, 5]);
  assert.equal(groupMode([{ mode: 'prebook', minDays: 1, maxDays: 3 }]).mode, 'prebook');
});

test('AV-09 only a predefined active reason is accepted (free text / unknown id rejected)', async () => {
  const Reason = require('../../src/models/ExpressClosureReason');
  Reason.findOne = () => chain(null);
  assert.equal(await svc.resolveReason('just because'), null);
  assert.equal(await svc.resolveReason(ID(7)), null);
  Reason.findOne = () => chain({ text: 'Weather' });
  assert.equal(await svc.resolveReason(ID(7)), 'Weather');
});
test('AV-10 cart lines in an off category / hidden sub-store get the reason message', async () => {
  const P = require('../../src/models/ExpressProduct');
  P.find = () => chain([{ _id: ID(1), category: 'Flowers' }, { _id: ID(2), category: 'Milk' }, { _id: ID(3), category: 'Eggs' }]);
  SP.find = () => chain([{ product: ID(1) }, { product: ID(2), subStore: ID(8) }, { product: ID(3) }]);
  Cat.find = () => chain([{ name: 'Eggs', offReason: 'No stock today' }]);
  Def.find = () => chain([{ _id: ID(8), name: 'Dairy', isActive: true }]);
  const store = { closures: [{ kind: 'category', key: 'Flowers', reason: 'Closed today for a holiday' }, { kind: 'subStore', key: ID(8), reason: 'Weather' }], shopLayout: { hiddenCategories: ['Flowers'] }, subStores: { assignments: [{ subStore: ID(8), isVisible: false }] } };
  const m = await svc.cartIssues(ID(9), [ID(1), ID(2), ID(3)], store);
  assert.equal(m.get(ID(1)), 'Flowers is not available today: Closed today for a holiday');
  assert.equal(m.get(ID(2)), 'Dairy is not available today: Weather');
  assert.equal(m.get(ID(3)), 'Eggs is not available today: No stock today');
});
