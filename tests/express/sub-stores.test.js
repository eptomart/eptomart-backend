// Express sub-stores: definitions, public shape, owner permissions, order filter, report
const test = require('node:test'); const assert = require('node:assert/strict');
const { fakeRes, chain } = require('./helpers');
const Def = require('../../src/models/ExpressSubStore'); const Store = require('../../src/models/ExpressStore');
const SP = require('../../src/models/ExpressStoreProduct'); const Order = require('../../src/models/ExpressOrder');
const c = require('../../src/controllers/expressSubStoreController');
const { buildOrderFilter } = require('../../src/utils/expressOrderQuery');
const ID = (n) => String(n).padStart(24, '0');

test('SS-01 definition validation + slug', () => {
  assert.equal(c._slugify('Fruits & Vegetables'), 'fruits-and-vegetables');
  assert.equal(c._cleanDef({ name: '  ' }).error, 'Sub-store name is required');
  const { o } = c._cleanDef({ name: 'Flowers', banner: 'javascript:alert(1)', thumbnail: 'https://x/y.png', accent: 'red', sortOrder: '3' });
  assert.equal(o.banner, ''); assert.equal(o.thumbnail, 'https://x/y.png'); assert.equal(o.accent, '#16a34a'); assert.equal(o.sortOrder, 3);
});

test('SS-02 public shape: off → nothing; hidden/inactive/empty dropped; featured first; store banner overrides', async () => {
  assert.deepEqual(await c.publicShape({ subStores: { enabled: false } }, []), { enabled: false, items: [] });
  const store = { subStores: { enabled: true, layout: 'banners', assignments: [
    { subStore: ID(1), isVisible: true, featured: false, sortOrder: 1 },
    { subStore: ID(2), isVisible: true, featured: true, sortOrder: 5, banner: 'https://store/banner.png' },
    { subStore: ID(3), isVisible: false, sortOrder: 0 },     // hidden at this store
    { subStore: ID(4), isVisible: true, sortOrder: 2 },      // definition inactive
    { subStore: ID(5), isVisible: true, sortOrder: 3 },      // no live products
  ] } };
  Def.find = () => chain([{ _id: ID(1), slug: 'proteins', name: 'Proteins', banner: 'https://def/p.png' }, { _id: ID(2), slug: 'flowers', name: 'Flowers', banner: 'https://def/f.png' }, { _id: ID(5), slug: 'dairy', name: 'Dairy' }]);
  const out = await c.publicShape(store, [ID(1), ID(1), ID(2), null, ID(3)]);
  assert.equal(out.enabled, true); assert.equal(out.layout, 'banners');
  assert.deepEqual(out.items.map(i => i.slug), ['flowers', 'proteins']);                 // featured first, dropped the rest
  assert.equal(out.items[0].banner, 'https://store/banner.png'); assert.equal(out.items[1].productCount, 2);
});

test('SS-03 owner can only use sub-stores assigned to their store, and only move if permitted', async () => {
  const mk = (subStores) => { Store.findById = () => chain({ subStores }); };
  const req = (body) => ({ manager: { store: ID(9) }, body });
  mk({ enabled: false }); let r = fakeRes(); await c.ownerAssignProducts(req({ productIds: [ID(7)], subStoreId: ID(1) }), r); assert.equal(r.statusCode, 403);
  mk({ enabled: true, ownerCanMoveProducts: false, assignments: [{ subStore: ID(1) }] }); r = fakeRes(); await c.ownerAssignProducts(req({ productIds: [ID(7)], subStoreId: ID(1) }), r); assert.equal(r.statusCode, 403);
  mk({ enabled: true, ownerCanMoveProducts: true, assignments: [{ subStore: ID(1) }] });
  r = fakeRes(); await c.ownerAssignProducts(req({ productIds: [ID(7)], subStoreId: ID(2) }), r); assert.equal(r.statusCode, 403);   // not assigned to this store
  let upd; SP.updateMany = async (q, u) => { upd = { q, u }; return { modifiedCount: 1 }; };
  r = fakeRes(); await c.ownerAssignProducts(req({ productIds: [ID(7)], subStoreId: ID(1) }), r);
  assert.equal(r.body.success, true); assert.equal(String(upd.q.store), ID(9)); assert.equal(String(upd.u.$set.subStore), ID(1));   // always scoped to the owner's own store
});

test('SS-04 owner banner needs the admin permission', async () => {
  const mk = (perm) => { const doc = { _id: ID(9), subStores: { enabled: true, ownerCanEditBanner: perm, assignments: [{ subStore: ID(1), banner: '' }] }, markModified() {}, async save() {} }; Store.findById = (id) => { const q = chain(doc); q.then = (f, rj) => Promise.resolve(doc).then(f, rj); return q; }; Store.findById.lean = null; return doc; };
  mk(false); let r = fakeRes(); await c.ownerBanner({ manager: { store: ID(9) }, params: { id: ID(1) }, body: { banner: 'https://a/b.png' } }, r); assert.equal(r.statusCode, 403);
});

test('SS-05 order filter by sub-store', () => {
  const f = buildOrderFilter({ subStore: ID(1) }, {}); assert.equal(String(f.subStoreIds), ID(1));
  const m = buildOrderFilter({ subStore: 'main' }, {}); assert.ok(m.$and[0].$or);
  assert.equal(buildOrderFilter({ subStore: 'junk' }, {}).subStoreIds, undefined);
});

test('SS-06 report groups by sub-store; null → Main shop', async () => {
  Order.aggregate = async () => [
    { _id: { s: null, n: null }, orders: [1, 2], units: 5, sales: 400 },
    { _id: { s: ID(1), n: 'Proteins' }, orders: [1], units: 2.5, sales: 900.456 },
  ];
  const r = fakeRes(); await c.ownerReport({ manager: { store: ID(9) }, query: {} }, r);
  assert.deepEqual(r.body.rows.map(x => x.name), ['Proteins', 'Main shop']); assert.equal(r.body.totalSales, 1300.46);
});

test('SS-DR delivery rule: validated, and "apply to all stores" pushes it onto every assignment of that sub-store', async () => {
  assert.equal(c._cleanDef({ name: 'X', deliveryMode: 'teleport' }).error, 'Choose same-day, pre-book or both');
  const { o } = c._cleanDef({ name: 'Hampers', deliveryMode: 'prebook', prebookMinDays: 2, prebookMaxDays: 1 });
  assert.equal(o.deliveryMode, 'prebook'); assert.equal(o.prebookMinDays, 2); assert.equal(o.prebookMaxDays, 2);   // max never below min
  const doc = { _id: ID(4), name: 'Hampers', save: async () => {} };
  Def.findById = async () => doc;
  Store.find = () => chain([{ _id: ID(8) }]);
  let call; Store.updateMany = async (q, u, opts) => { call = { q, u, opts }; return { modifiedCount: 3 }; };
  const res = fakeRes();
  await c.updateDef({ params: { id: ID(4) }, body: { deliveryMode: 'prebook', prebookMinDays: 2, prebookMaxDays: 5, applyToAll: true } }, res);
  assert.equal(res.body.applied, 3);
  assert.equal(call.u.$set['subStores.assignments.$[a].deliveryMode'], 'prebook');
  assert.equal(call.u.$set['subStores.assignments.$[a].prebookMinDays'], 2);
  // without applyToAll the stores are left alone
  call = null; const r2 = fakeRes();
  await c.updateDef({ params: { id: ID(4) }, body: { deliveryMode: 'both' } }, r2);
  assert.equal(call, null); assert.equal(r2.body.applied, 0);
});
