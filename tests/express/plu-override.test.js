// Store owner PLU override
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeRes, chain } = require('./helpers');
const SP = require('../../src/models/ExpressStoreProduct');
const owner = require('../../src/controllers/expressOwnerController');

const prod = (id, plu, name) => ({ _id: id, plu, name, koyambeduProduct: { name } });
let mine, others, updates;
const setup = () => {
  updates = [];
  mine = { _id: 'sp1', product: prod('p1', 110, 'Tomato') };
  others = [
    { _id: 'sp2', product: prod('p2', 120, 'Onion') },
    { _id: 'sp3', product: prod('p3', 130, 'Potato'), pluOverride: 555 },
  ];
  SP.findOne = () => chain(mine);
  SP.find = () => chain(others);
  SP.updateOne = async (q, u) => { updates.push(u); };
};
const call = async (plu, productId = 'p1') => { const r = fakeRes(); await owner.setItemPlu({ manager: { store: 's1' }, params: { productId }, body: { plu } }, r); return r; };

test('PLU-01 owner sets a free custom code', async () => {
  setup(); const r = await call(77);
  assert.equal(r.body.success, true); assert.equal(r.body.plu, 77); assert.equal(r.body.pluIsCustom, true);
  assert.deepEqual(updates[0], { $set: { pluOverride: 77 } });
});
test('PLU-02 clash with another product\'s system code or override is rejected', async () => {
  setup(); let r = await call(120); assert.equal(r.statusCode, 409); assert.match(r.body.message, /Onion/);
  setup(); r = await call(555); assert.equal(r.statusCode, 409); assert.match(r.body.message, /Potato/);
});
test('PLU-03 clearing reverts to the system code', async () => {
  setup(); const r = await call(null);
  assert.equal(r.body.plu, 110); assert.equal(r.body.pluIsCustom, false); assert.deepEqual(updates[0], { $unset: { pluOverride: 1 } });
});
test('PLU-04 typing the system code itself just clears the override', async () => {
  setup(); const r = await call(110);
  assert.equal(r.body.pluIsCustom, false); assert.deepEqual(updates[0], { $unset: { pluOverride: 1 } });
});
test('PLU-05 invalid codes / product not in store', async () => {
  setup(); for (const bad of [0, -3, 12345, 1.5, 'abc']) assert.equal((await call(bad)).statusCode, 400);
  setup(); SP.findOne = () => chain(null); assert.equal((await call(77)).statusCode, 404);
});
test('PLU-06 effectivePlu prefers the override', () => {
  assert.equal(SP.effectivePlu({ pluOverride: 9, product: { plu: 110 } }), 9);
  assert.equal(SP.effectivePlu({ product: { plu: 110 } }), 110);
  assert.equal(SP.effectivePlu({ product: {} }), null);
});
