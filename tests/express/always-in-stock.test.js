// Online-only, always-in-stock store mode
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeRes, chain } = require('./helpers');
const Store = require('../../src/models/ExpressStore');
const mode = require('../../src/services/expressStoreMode');
const bulk = require('../../src/controllers/expressBulkUploadController');
const { clear } = require('../../src/utils/ttlCache');

process.env.NODE_ENV = 'test-mode-check';   // lets the unit test bypass the "DB connected" guard
test('AS-01 stock is unlimited unless stocked out; normal stores untouched', async () => {
  clear('express:ais:');
  Store.findById = () => chain({ alwaysInStock: true });
  const sps = [{ stockQty: 0, manualOut: false }, { stockQty: 5, manualOut: true }];
  assert.equal(await mode.applyStock('sA', sps), true);
  assert.equal(sps[0].stockQty, mode.UNLIMITED); assert.equal(sps[1].stockQty, 0);
  clear('express:ais:'); Store.findById = () => chain({ alwaysInStock: false });
  const normal = [{ stockQty: 3 }]; assert.equal(await mode.applyStock('sB', normal), false); assert.equal(normal[0].stockQty, 3);
});
test('AS-02 only the authorised super admin can switch the mode', async () => {
  const gate = (user) => { const r = fakeRes(); let ok = false; bulk.bulkUploaderOnly({ user }, r, () => { ok = true; }); return ok || r.statusCode; };
  assert.equal(gate({ role: 'superAdmin', phone: '6383353101' }), true);
  assert.equal(gate({ role: 'superAdmin', phone: '9876543210' }), 403);
  Store.findByIdAndUpdate = (id, upd) => chain({ _id: id, name: 'Koyambedu', alwaysInStock: upd.$set.alwaysInStock });
  const r = fakeRes(); await bulk.setAlwaysInStock({ params: { storeId: 's1' }, body: { enabled: true } }, r);
  assert.equal(r.body.store.alwaysInStock, true);
});
