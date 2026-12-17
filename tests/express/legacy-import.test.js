// Fruit Baskets & Hampers → Express sub-stores
const test = require('node:test'); const assert = require('node:assert/strict');
const { chain } = require('./helpers');
const FB = require('../../src/models/FruitBasketProduct'); const EP = require('../../src/models/ExpressProduct');
const Store = require('../../src/models/ExpressStore'); const SP = require('../../src/models/ExpressStoreProduct');
const OL = require('../../src/models/ExpressOnlineListing'); const Def = require('../../src/models/ExpressSubStore');
const svc = require('../../src/services/expressLegacyImport');
const ID = (n) => String(n).padStart(24, '0');

test('LI-01 hampers/gifts go to Gift Hampers, everything else to Fruit Baskets', () => {
  assert.equal(svc.guessTarget({ name: 'Diwali Gift Hamper' }), 'gift-hampers');
  assert.equal(svc.guessTarget({ name: 'Seasonal Fruit Basket', slug: 'seasonal-fruit-basket' }), 'fruit-baskets');
});
test('LI-02 import creates product + store row + online listing, assigns pre-book sub-stores, and is re-runnable', async () => {
  const made = { ep: [], sp: [], ol: [] }; const imported = new Set();
  const store = { _id: ID(9), subStores: { enabled: false, assignments: [] }, async save() { this.saved = true; } };
  Store.findById = async () => store;
  const defs = {}; Def.findOne = async ({ slug }) => defs[slug] || null; Def.create = async (d) => (defs[d.slug] = { _id: ID(defs ? Object.keys(defs).length + 50 : 50), ...d, async save() {} });
  FB.findById = (id) => chain({ _id: id, name: id === ID(1) ? 'Mixed Fruit Basket' : 'Festive Gift Hamper', price: 999, compareAtPrice: 1200, images: ['i.jpg'], contents: [{ item: 'Apple', qty: '4 pcs' }], stock: null, isActive: true, isAvailable: true });
  EP.exists = async (q) => imported.has(String(q.legacyFruitBasket)); EP.create = async (d) => { made.ep.push(d); imported.add(String(d.legacyFruitBasket)); return { _id: ID(70 + made.ep.length), ...d }; };
  SP.create = async (d) => made.sp.push(d); OL.create = async (d) => made.ol.push(d);
  const picks = [{ id: ID(1), target: 'fruit-baskets' }, { id: ID(2), target: 'gift-hampers' }, { id: ID(3), target: 'bogus' }];
  let r = await svc.importProducts(ID(9), picks, {});
  assert.deepEqual(r, { created: 2, skipped: 0 });
  assert.equal(made.sp[0].priceOverride, 999); assert.equal(made.sp[0].stockQty, 9999); assert.equal(made.ol[0].mrp, 1200);
  assert.match(made.ep[0].description, /What's inside:\nApple — 4 pcs/);
  assert.equal(store.subStores.enabled, true); assert.equal(store.subStores.assignments.length, 2);
  assert.equal(store.subStores.assignments[0].deliveryMode, 'prebook');
  r = await svc.importProducts(ID(9), picks, {}); assert.deepEqual(r, { created: 0, skipped: 2 });   // nothing duplicated
});
