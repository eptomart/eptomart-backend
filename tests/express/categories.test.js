// Express categories (owner / admin)
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeRes, chain } = require('./helpers');
const Cat = require('../../src/models/ExpressCategory');
const Prod = require('../../src/models/ExpressProduct');
const owner = require('../../src/controllers/expressOwnerController');

let store, created;
const reset = (existing = []) => {
  created = []; store = existing;
  Cat.findOne = (q) => chain(store.find(c => (!q.name || q.name.test(c.name)) && (!q._id || String(q._id.$ne ?? q._id) !== String(c._id))) || null);
  Cat.create = async (d) => { const c = { _id: `c${created.length + 1}`, ...d }; created.push(c); return c; };
  Cat.findById = async (id) => { const c = store.find(x => x._id === id); return c ? { ...c, save: async () => {} } : null; };
  Cat.deleteOne = async () => ({});
  Prod.countDocuments = async () => 0;
  Prod.updateMany = async () => ({});
};
const mgr = (isAdmin = false) => ({ _id: 'u1', name: 'Owner', store: 's1', isAdmin });
const call = async (fn, body, isAdmin = false, params = {}) => { const r = fakeRes(); await owner[fn]({ manager: mgr(isAdmin), body, params }, r); return r; };

test('CAT-01 owner creates a store category', async () => {
  reset(); const r = await call('createCategory', { name: 'Dairy' });
  assert.equal(r.statusCode, 201); assert.equal(created[0].store, 's1'); assert.equal(r.body.category.shared, false);
});
test('CAT-02 duplicate name (any case) rejected', async () => {
  reset([{ _id: 'c9', name: 'Dairy', store: null }]); const r = await call('createCategory', { name: 'dairy' });
  assert.equal(r.statusCode, 409);
});
test('CAT-03 only admin can create a shared category', async () => {
  reset(); let r = await call('createCategory', { name: 'Snacks', shared: true }, false);
  assert.equal(created[0].store, 's1');
  reset(); r = await call('createCategory', { name: 'Snacks', shared: true }, true);
  assert.equal(created[0].store, null); assert.equal(r.body.category.shared, true);
});
test('CAT-04 empty name rejected', async () => {
  reset(); assert.equal((await call('createCategory', { name: '  ' })).statusCode, 400);
});
test('CAT-05 owner cannot edit or delete a shared category; admin can', async () => {
  reset([{ _id: 'c1', name: 'Fruits', store: null }]);
  assert.equal((await call('renameCategory', { name: 'Fresh Fruits' }, false, { id: 'c1' })).statusCode, 403);
  assert.equal((await call('deleteCategory', {}, false, { id: 'c1' })).statusCode, 403);
  assert.equal((await call('renameCategory', { name: 'Fresh Fruits' }, true, { id: 'c1' })).body.success, true);
});
test('CAT-06 delete blocked while products use it', async () => {
  reset([{ _id: 'c2', name: 'Dairy', store: 's1' }]); Prod.countDocuments = async () => 3;
  const r = await call('deleteCategory', {}, false, { id: 'c2' }); assert.equal(r.statusCode, 409); assert.match(r.body.message, /3 products/);
});
