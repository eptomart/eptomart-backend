// Market owners must not reach the Chennai admin while markets are switched off
const test = require('node:test');
const assert = require('node:assert/strict');
const { adminOnly } = require('../../src/middleware/adminAuth');
const User = require('../../src/models/User');
const ctrl = require('../../src/controllers/marketController');

const run = (user) => { const r = { code: 200, next: false }; adminOnly({ user, originalUrl: '/api/koyambedu/admin/orders' }, { status: (c) => { r.code = c; return { json: () => {} }; } }, () => { r.next = true; }); return r; };
const owner = { role: 'user', permissions: [], marketIds: ['BLR'] };
const legacy = { role: 'admin', permissions: ['koyambedu'], marketIds: ['BLR'] };

test('MO-01 markets off: owners are refused, normal admins are not affected', () => {
  delete process.env.MULTI_MARKET;
  assert.deepEqual(run(owner), { code: 403, next: false }); assert.deepEqual(run(legacy), { code: 403, next: false });
  assert.equal(run({ role: 'admin', permissions: ['koyambedu'], marketIds: [] }).next, true);
  assert.equal(run({ role: 'superAdmin' }).next, true);
});
test('MO-02 markets on: owners get in (the market check in `protect` then limits them to their own)', () => {
  process.env.MULTI_MARKET = 'on'; assert.equal(run(owner).next, true); assert.equal(run(legacy).next, true); delete process.env.MULTI_MARKET;
});
test('MO-03 owners cannot be added while markets are off', async () => {
  let looked = false; User.findOne = async () => { looked = true; return null; };
  const r = {}; await ctrl.addOwner({ body: { phone: '9876543210' }, params: { id: 'x' } }, { status: (c) => { r.code = c; return { json: (b) => { r.body = b; } }; } });
  assert.equal(r.code, 400); assert.match(r.body.message, /not switched on/); assert.equal(looked, false);
});
