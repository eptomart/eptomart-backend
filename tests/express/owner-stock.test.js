// Owner one-page stock actions (no database)
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeRes, chain } = require('./helpers');
const SP = require('../../src/models/ExpressStoreProduct');
const Log = require('../../src/models/ExpressStockLog');
const AuditLog = require('../../src/models/ExpressAuditLog');
const { A88Store } = require('../../src/models/A88');
const owner = require('../../src/controllers/expressOwnerController');

let sp, logs, linked;
const setup = ({ stock = 10, kbd = null, isLinked = false } = {}) => {
  require('../../src/utils/ttlCache').clear('a88:link:');
  logs = []; linked = isLinked;
  sp = { stockQty: stock, product: { _id: 'p1', name: 'Tomato', koyambeduProduct: kbd }, save: async function () { return this; } };
  SP.findOne = () => chain(sp);
  Log.create = async (d) => { logs.push(d); return d; };
  AuditLog.create = async () => ({});
  A88Store.findOne = () => chain(linked ? { _id: 'a1' } : null);
};
const call = async (body) => { const r = fakeRes(); await owner.setItemStock({ manager: { store: 's1', name: 'Own' }, params: { productId: 'p1' }, body }, r); return r; };

test('OS-01 add increases stock and logs an addition', async () => {
  setup(); const r = await call({ action: 'add', qty: 5 });
  assert.equal(r.body.stockQty, 15); assert.equal(logs[0].type, 'addition');
});
test('OS-02 loss needs a reason, never goes below zero', async () => {
  setup(); assert.equal((await call({ action: 'loss', qty: 3 })).statusCode, 400);
  const r = await call({ action: 'loss', qty: 50, reason: 'spoiled' });
  assert.equal(r.body.stockQty, 0); assert.equal(logs[0].qty, 10); assert.equal(logs[0].type, 'loss');
});
test('OS-03 empty writes the whole stock off as a loss', async () => {
  setup({ stock: 7 }); const r = await call({ action: 'empty', reason: 'end of day' });
  assert.equal(r.body.stockQty, 0); assert.equal(logs[0].qty, 7); assert.equal(logs[0].type, 'loss');
  setup({ stock: 0 }); assert.equal((await call({ action: 'empty', reason: 'x' })).statusCode, 400);
});
test('OS-04 set: raising logs addition, lowering needs a reason and logs loss', async () => {
  setup(); let r = await call({ action: 'set', qty: 14 }); assert.equal(r.body.stockQty, 14); assert.equal(logs[0].type, 'addition'); assert.equal(logs[0].qty, 4);
  setup(); assert.equal((await call({ action: 'set', qty: 2 })).statusCode, 400);
  r = await call({ action: 'set', qty: 2, reason: 'recount' }); assert.equal(r.body.stockQty, 2); assert.equal(logs[0].type, 'loss'); assert.equal(logs[0].qty, 8);
});
test('OS-05 A88-connected store cannot add Koyambedu stock by hand', async () => {
  setup({ kbd: 'k1', isLinked: true });
  assert.equal((await call({ action: 'add', qty: 5 })).statusCode, 400);
  assert.equal((await call({ action: 'set', qty: 50 })).statusCode, 400);
  // own products (no Koyambedu link) can still be added manually
  setup({ kbd: null, isLinked: true }); assert.equal((await call({ action: 'add', qty: 5 })).body.stockQty, 15);
});
test('OS-06 unknown action / product not in store', async () => {
  setup(); assert.equal((await call({ action: 'wat' })).statusCode, 400);
  SP.findOne = () => chain(null); assert.equal((await call({ action: 'add', qty: 1 })).statusCode, 404);
});

test('OS-07 stock boost / pull are no-ops for stores not connected to A88', async () => {
  setup(); // A88Store.findOne → null
  const a88 = require('../../src/services/a88Service');
  assert.equal((await a88.stockBoost('s1', ['p1'])).size, 0);
  await a88.pullForSale('s1', 'p1', 5); // must not throw
});
