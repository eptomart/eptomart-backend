// Express order phases: forward-only, packed phase, rider details
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeRes } = require('./helpers');
const Order = require('../../src/models/ExpressOrder');
const mgr = require('../../src/controllers/expressManagerController');

let doc;
const mk = (status) => { doc = { orderStatus: status, paymentStatus: 'paid', timeline: [], save: async function () { return this; }, deliveryAddress: {} }; Order.findOne = async () => doc; };
const call = async (body) => { const r = fakeRes(); await mgr.updateOrderStatus({ params: { orderId: 'o1' }, body, manager: { store: 's1', name: 'Ravi', _id: 'm1' }, managerRole: 'manager' }, r); return r; };

test('PH-01 schema allows the packed phase', () => {
  assert.ok(Order.schema.path('orderStatus').enumValues.includes('packed'));
});
test('PH-02 preparing → packed → out_for_delivery → delivered, any order', async () => {
  mk('preparing'); assert.equal((await call({ status: 'packed' })).body.success, true); assert.equal(doc.orderStatus, 'packed');
  assert.equal((await call({ status: 'out_for_delivery', riderName: 'Kumar', riderPhone: '98765 43210' })).body.success, true);
  assert.equal(doc.rider.name, 'Kumar'); assert.equal(doc.rider.phone, '9876543210');
  assert.match(doc.timeline.at(-1).note, /rider Kumar/);
  assert.equal((await call({ status: 'delivered' })).body.success, true);
  assert.equal((await call({ status: 'packed' })).body.success, true);   // may also step back
});
test('PH-03 bad rider phone is rejected; rider optional', async () => {
  mk('packed'); assert.equal((await call({ status: 'out_for_delivery', riderName: 'K', riderPhone: '123' })).statusCode, 400);
  mk('packed'); assert.equal((await call({ status: 'out_for_delivery' })).body.success, true);
});
test('PH-04 phases can be skipped forward (confirmed → out_for_delivery)', async () => {
  mk('confirmed'); assert.equal((await call({ status: 'out_for_delivery' })).body.success, true);
});
