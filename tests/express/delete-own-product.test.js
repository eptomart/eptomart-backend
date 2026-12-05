const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeRes } = require('./helpers');
const Prod = require('../../src/models/ExpressProduct'), SP = require('../../src/models/ExpressStoreProduct'), OL = require('../../src/models/ExpressOnlineListing');
const owner = require('../../src/controllers/expressOwnerController');

test('DP-01 owner deletes a product their store created; shared / other-store products are refused', async () => {
  const calls = [];
  Prod.findOne = async (q) => (String(q.ownerStore) === 's1' && q._id === 'mine') ? { _id: 'mine', name: 'Guava' } : null;
  Prod.deleteOne = async (q) => { calls.push(['prod', q._id]); };
  SP.deleteMany = async (q) => { calls.push(['sp', q.product]); }; OL.deleteMany = async (q) => { calls.push(['ol', q.product]); };
  const call = async (id) => { const r = fakeRes(); await owner.deleteOwnProduct({ manager: { store: 's1', name: 'O', _id: 'u' }, params: { productId: id } }, r); return r; };
  assert.equal((await call('shared')).statusCode, 404);
  const ok = await call('mine'); assert.equal(ok.body.success, true);
  assert.deepEqual(calls.map(c => c[0]).sort(), ['ol', 'prod', 'sp']);
});

test('DP-02 bulk delete: own products deleted, shared ones only removed from the store', async () => {
  const log = [];
  Prod.find = () => ({ select: () => ({ lean: async () => [{ _id: 'own1' }] }) });
  Prod.deleteOne = async (q) => log.push(['prod', q._id]);
  OL.deleteMany = async () => {}; OL.updateMany = async () => log.push(['hide']);
  SP.deleteMany = async () => {}; SP.findOne = async (q) => (q.product === 'sh1' ? { _id: 'spx' } : null); SP.deleteOne = async () => log.push(['spdel']);
  require('../../src/models/ExpressCart').updateMany = () => ({ catch() {} });
  const r = fakeRes(); await owner.bulkDelete({ manager: { store: 's1', name: 'O', _id: 'u' }, body: { productIds: ['own1', 'sh1', 'ghost'] } }, r);
  assert.equal(r.body.deleted, 1); assert.equal(r.body.removed, 1);
  assert.equal((await (async () => { const x = fakeRes(); await owner.bulkDelete({ manager: { store: 's1' }, body: { productIds: [] } }, x); return x; })()).statusCode, 400);
});
