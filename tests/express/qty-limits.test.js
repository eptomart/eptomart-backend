// Store owner min / max order quantity override
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeRes, chain } = require('./helpers');
const SP = require('../../src/models/ExpressStoreProduct');
const owner = require('../../src/controllers/expressOwnerController');

let sp, updates;
const setup = (extra = {}) => {
  updates = [];
  sp = { _id: 'sp1', product: { minOrderQty: 0.25, maxOrderQty: 10 }, ...extra };
  SP.findOne = () => chain(sp);
  SP.findById = () => chain({ ...sp, ...(updates.at(-1)?.$set || {}), ...Object.fromEntries(Object.keys(updates.at(-1)?.$unset || {}).map(k => [k, null])) });
  SP.updateOne = async (q, u) => { updates.push(u); };
};
const call = async (body) => { const r = fakeRes(); await owner.setItemLimits({ manager: { store: 's1' }, params: { productId: 'p1' }, body }, r); return r; };

test('QTY-01 owner sets min and max for their store', async () => {
  setup(); const r = await call({ min: 1, max: 5 });
  assert.equal(r.body.success, true); assert.deepEqual(updates[0], { $set: { minQtyOverride: 1, maxQtyOverride: 5 } });
  assert.equal(r.body.minQty, 1); assert.equal(r.body.maxQty, 5);
});
test('QTY-02 blank/null goes back to the product default', async () => {
  setup({ minQtyOverride: 1 }); const r = await call({ min: null });
  assert.deepEqual(updates[0], { $unset: { minQtyOverride: 1 } }); assert.equal(r.body.minQty, 0.25);
});
test('QTY-03 max below min is rejected; invalid numbers rejected', async () => {
  setup(); assert.equal((await call({ min: 5, max: 2 })).statusCode, 400);
  setup(); assert.equal((await call({ max: 0.1 })).statusCode, 400);
  setup(); for (const bad of [0, -1, 'abc']) assert.equal((await call({ min: bad })).statusCode, 400);
});
test('QTY-04 only the keys sent are changed; product not in store = 404', async () => {
  setup(); await call({ max: 8 }); assert.deepEqual(updates[0], { $set: { maxQtyOverride: 8 } });
  setup(); SP.findOne = () => chain(null); assert.equal((await call({ max: 8 })).statusCode, 404);
});
test('QTY-05 effectiveMin / effectiveMax prefer the store override', () => {
  assert.equal(SP.effectiveMin({ minQtyOverride: 2 }, { minOrderQty: 0.25 }), 2);
  assert.equal(SP.effectiveMin({}, { minOrderQty: 0.25 }), 0.25);
  assert.equal(SP.effectiveMax({ maxQtyOverride: 4 }, { maxOrderQty: 10 }), 4);
  assert.equal(SP.effectiveMax({}, {}), null);
});
