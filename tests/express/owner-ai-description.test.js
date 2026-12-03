// Owner AI description generator: wraps the admin writer, limits input, rate-limits per store
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeRes } = require('./helpers');
const admin = require('../../src/controllers/expressAdminController');
const owner = require('../../src/controllers/expressOwnerController');

test('AID-01 passes name/category/unit and owner notes to the writer', async () => {
  let got; const orig = admin.generateProductDescription;
  admin.generateProductDescription = async (req, res) => { got = req.body; res.json({ success: true, description: 'ok' }); };
  const r = fakeRes();
  await owner.generateDescription({ manager: { store: 'sAid1' }, body: { name: 'Tomato', category: 'Vegetables', unit: 'kg', notes: 'farm fresh', extra: 'ignored' } }, r);
  admin.generateProductDescription = orig;
  assert.deepEqual(got, { name: 'Tomato', category: 'Vegetables', unit: 'kg', shortNote: 'farm fresh' });
  assert.equal(r.body.success, true);
});
test('AID-02 a store is limited to 40 generations per hour', async () => {
  const orig = admin.generateProductDescription;
  admin.generateProductDescription = async (req, res) => res.json({ success: true, description: 'ok' });
  let last;
  for (let i = 0; i < 41; i++) { last = fakeRes(); await owner.generateDescription({ manager: { store: 'sAid2' }, body: { name: 'X' } }, last); }
  admin.generateProductDescription = orig;
  assert.equal(last.statusCode, 429);
});
