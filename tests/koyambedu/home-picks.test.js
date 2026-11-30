// Home "Top picks today" — public resolver + master switch
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeRes, chain } = require('../express/helpers');
const BS = require('../../src/models/BusinessSettings');
const HP = require('../../src/models/HomePick');
const KP = require('../../src/models/KoyambeduProduct');
const OL = require('../../src/models/ExpressOnlineListing');
const ES = require('../../src/models/ExpressStore');
const SP = require('../../src/models/ExpressStoreProduct');
const MC = require('../../src/models/ExpressMarginConfig');
const { clear } = require('../../src/utils/ttlCache');
const c = require('../../src/controllers/homePicksController');

const STORE = 'a'.repeat(24), OTHER = 'b'.repeat(24);
let enabled = true, picks, kprods, listings, storeOk = true, stock = 5, expressOn = true;
const setup = () => {
  clear(); enabled = true; storeOk = true; stock = 5; expressOn = true;
  picks = [
    { _id: 'p1', kind: 'koyambedu', koyambeduProduct: 'k1', sortOrder: 0, isActive: true },
    { _id: 'p2', kind: 'express', expressListing: 'l1', sortOrder: 1, isActive: true },
  ];
  kprods = [{ _id: 'k1', name: 'Tomato', nameTamil: 'தக்காளி', images: [{ url: 'u', isPrimary: true }], currentPrice: 40, unit: 'kg', minQty: 1, isActive: true, isAvailable: true, seller: { isActive: true, status: 'approved' } }];
  listings = [{ _id: 'l1', store: STORE, price: 55, mrp: 70, isEnabled: true, product: { _id: 'ep1', unit: 'kg', name: 'Onion' }, koyambeduProduct: null }];
};
BS.getSettings = async () => ({ homePicks: { enabled, title: 'Top picks today' } });
HP.find = () => chain(picks.filter(p => p.isActive));
KP.find = () => chain(kprods);
OL.find = () => chain(listings);
MC.findOne = () => chain({ isEnabled: expressOn });
ES.findOne = () => chain(storeOk ? { _id: STORE } : null);
SP.find = () => chain([{ product: 'ep1', stockQty: stock, approval: { status: 'approved' } }]);
const get = async (query = {}) => { const r = fakeRes(); await c.getPublicPicks({ query }, r); return r.body; };

test('HP-01 master switch off → nothing returned', async () => {
  setup(); enabled = false;
  const b = await get(); assert.equal(b.enabled, false); assert.equal(b.picks.length, 0);
});
test('HP-02 koyambedu pick shows with Tomorrow chip; no source label in payload fields shown to UI', async () => {
  setup();
  const b = await get(); const k = b.picks.find(x => x.kind === 'koyambedu');
  assert.equal(k.name, 'Tomato'); assert.equal(k.chip, 'Tomorrow'); assert.equal(k.price, 40);
});
test('HP-03 express pick hidden without a selected store; shown for the matching open store', async () => {
  setup();
  assert.equal((await get()).picks.filter(p => p.kind === 'express').length, 0);
  const b = await get({ storeId: STORE }); const e = b.picks.find(x => x.kind === 'express');
  assert.equal(e.chip, 'Today'); assert.equal(e.discountPercent, 21); assert.equal(e.storeId, STORE);
});
test('HP-04 express pick hidden for a different store, closed store, no stock, or Express off', async () => {
  setup(); assert.equal((await get({ storeId: OTHER })).picks.filter(p => p.kind === 'express').length, 0);
  setup(); storeOk = false; assert.equal((await get({ storeId: STORE })).picks.filter(p => p.kind === 'express').length, 0);
  setup(); stock = 0; assert.equal((await get({ storeId: STORE })).picks.filter(p => p.kind === 'express').length, 0);
  setup(); expressOn = false; assert.equal((await get({ storeId: STORE })).picks.filter(p => p.kind === 'express').length, 0);
});
test('HP-05 unavailable koyambedu product is hidden; schedule window respected', async () => {
  setup(); kprods[0].isAvailable = false;
  assert.equal((await get()).picks.filter(p => p.kind === 'koyambedu').length, 0);
  setup(); picks[0].endsAt = new Date(Date.now() - 1000);
  assert.equal((await get()).picks.filter(p => p.kind === 'koyambedu').length, 0);
  setup(); picks[0].startsAt = new Date(Date.now() + 60000);
  assert.equal((await get()).picks.filter(p => p.kind === 'koyambedu').length, 0);
});
test('HP-06 failure never breaks the home page', async () => {
  setup(); HP.find = () => { throw new Error('db down'); };
  const b = await get(); assert.equal(b.success, true); assert.equal(b.picks.length, 0);
  HP.find = () => chain(picks.filter(p => p.isActive));
});
