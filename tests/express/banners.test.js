// Express hero banners: per-store assignment, visibility and 5-per-store limit
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeRes, chain } = require('./helpers');
const Banner = require('../../src/models/ExpressBanner');
const Store = require('../../src/models/ExpressStore');
const customer = require('../../src/controllers/expressCustomerController');
const admin = require('../../src/controllers/expressAdminController');

const S1 = 'a'.repeat(24), S2 = 'b'.repeat(24);

test('BAN-01 no storeId → no banners (never shown outside a store)', async () => {
  Banner.find = () => { throw new Error('should not query'); };
  const r = fakeRes(); await customer.getActiveBanners({ query: {} }, r);
  assert.deepEqual(r.body.banners, []);
});
test('BAN-02 valid store → query filters by that store and caps at 5', async () => {
  let q, lim;
  Banner.find = (f) => { q = f; return { sort: () => ({ limit: (n) => { lim = n; return { select: () => ({ lean: async () => [{ title: 'x' }] }) }; } }) }; };
  const r = fakeRes(); await customer.getActiveBanners({ query: { storeId: S1 } }, r);
  assert.equal(r.body.banners.length, 1); assert.equal(lim, 5);
  assert.ok(JSON.stringify(q).includes(S1));
});
test('BAN-03 create is rejected when a target store already has 5 live banners', async () => {
  const live = Array.from({ length: 5 }, () => ({ stores: [S1] }));
  Banner.find = () => ({ select: () => ({ lean: async () => live }) });
  Store.find = () => ({ select: () => ({ lean: async () => [{ _id: S1, name: 'Anna Nagar' }, { _id: S2, name: 'Adyar' }] }) });
  const r = fakeRes(); await admin.createBanner({ body: { title: 'Sale', stores: JSON.stringify([S1]) }, user: { name: 'A' } }, r);
  assert.equal(r.statusCode, 400); assert.match(r.body.message, /Anna Nagar/);
});
test('BAN-04 a banner for another store is not blocked by a full store', async () => {
  const live = Array.from({ length: 5 }, () => ({ stores: [S1] }));
  Banner.find = () => ({ select: () => ({ lean: async () => live }) });
  Store.find = () => ({ select: () => ({ lean: async () => [{ _id: S1, name: 'Anna Nagar' }, { _id: S2, name: 'Adyar' }] }) });
  let saved = false;
  const orig = Banner.prototype.save; Banner.prototype.save = async function () { saved = true; return this; };
  const r = fakeRes(); await admin.createBanner({ body: { title: 'Sale', stores: JSON.stringify([S2]) }, user: { name: 'A' } }, r);
  Banner.prototype.save = orig;
  assert.equal(saved, true); assert.equal(r.statusCode, 201);
});
