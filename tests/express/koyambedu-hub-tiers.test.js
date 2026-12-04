// Hub-wise delivery tiers: tier lookup + admin save validation
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../../src/models/KoyambeduSettings');
const c = require('../../src/controllers/koyambeduHubController');

test('HT-01 tierCharge picks the first tier covering the distance; null beyond the last', () => {
  const t = [{ upToKm: 10, charge: 60 }, { upToKm: 5, charge: 0 }, { upToKm: 20, charge: 120 }];
  assert.equal(S.tierCharge(t, 3), 0); assert.equal(S.tierCharge(t, 5), 0);
  assert.equal(S.tierCharge(t, 5.1), 60); assert.equal(S.tierCharge(t, 12), 120);
  assert.equal(S.tierCharge(t, 25), null); assert.equal(S.tierCharge([], 3), null); assert.equal(S.tierCharge(undefined, 3), null);
});
test('HT-02 admin save sorts tiers and rejects bad ones', async () => {
  const res = () => ({ code: 200, body: null, status(n) { this.code = n; return this; }, json(b) { this.body = b; return this; } });
  const hub = (tiers) => ({ body: { hubs: [{ name: 'Tambaram', lat: 12.9, lng: 80.1, deliveryTiers: tiers }] } });
  let r = res(); await c.save(hub([{ upToKm: 10, charge: 60 }, { upToKm: 10, charge: 70 }]), r); assert.equal(r.code, 400);
  r = res(); await c.save(hub([{ upToKm: 5, charge: -1 }]), r); assert.equal(r.code, 400);
  r = res(); await c.save(hub([{ upToKm: 0, charge: 5 }]), r); assert.equal(r.code, 400);
  let saved; S.findOneAndUpdate = async (_q, u) => { saved = u.$set.hubs; return { hubs: saved }; };
  r = res(); await c.save(hub([{ upToKm: 10, charge: 60 }, { upToKm: 5, charge: 0 }, { upToKm: '', charge: '' }]), r);
  assert.equal(r.body?.success, true); assert.deepEqual(saved[0].deliveryTiers, [{ upToKm: 5, charge: 0 }, { upToKm: 10, charge: 60 }]);
});
