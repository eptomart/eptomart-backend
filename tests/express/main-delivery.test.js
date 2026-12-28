// Main-shop delivery rule: pre-orders only (same-day OFF) for items outside any sub-store
const test = require('node:test'); const assert = require('node:assert/strict');
const { fakeRes, chain } = require('./helpers');
const Store = require('../../src/models/ExpressStore'); const SP = require('../../src/models/ExpressStoreProduct'); const Def = require('../../src/models/ExpressSubStore');
const svc = require('../../src/services/expressAvailability');
const avail = require('../../src/controllers/expressAvailabilityController');
const ID = (n) => String(n).padStart(24, '0');

test('MD-01 default is same-day; prebook/both honoured; days clamped', () => {
  assert.equal(svc.mainMeta(null).mode, 'same_day');
  assert.deepEqual(svc.mainMeta({ mainDelivery: { mode: 'prebook', minDays: 2, maxDays: 1 } }), { key: 'main', name: 'Main shop', mode: 'prebook', minDays: 2, maxDays: 2 });
  assert.equal(svc.mainMeta({ mainDelivery: { mode: 'nonsense' } }).mode, 'same_day');
});

test('MD-02 main shop pre-order: every plain line is prebook with the minimum days; groupMode carries it', async () => {
  const store = { mainDelivery: { mode: 'prebook', minDays: 2, maxDays: 5 }, subStores: { enabled: false } };
  const gm = await svc.lineGroups(ID(1), [ID(7), ID(8)], store);
  const g = svc.groupMode([gm.get(ID(7)), gm.get(ID(8))]);
  assert.deepEqual(g, { mode: 'prebook', minDays: 2, maxDays: 5 });
});

test('MD-03 same-day sub-store items are NOT held back by a pre-order main shop (own group)', async () => {
  const store = { mainDelivery: { mode: 'prebook', minDays: 2, maxDays: 5 }, subStores: { enabled: true, assignments: [{ subStore: ID(4), deliveryMode: 'same_day' }] } };
  SP.find = () => chain([{ product: ID(8), subStore: ID(4) }]);
  Def.find = () => chain([{ _id: ID(4), name: 'Dairy', isActive: true }]);
  const gm = await svc.lineGroups(ID(1), [ID(7), ID(8)], store);
  assert.equal(gm.get(ID(7)).key, 'main'); assert.equal(gm.get(ID(7)).mode, 'prebook');
  assert.equal(gm.get(ID(8)).key, 'sameday'); assert.equal(gm.get(ID(8)).mode, 'same_day');
});

test('MD-04 owner can set it; invalid mode rejected; admin switch updates every store', async () => {
  let r = fakeRes(); await avail.ownerSet({ manager: { store: ID(1) }, body: { mainDelivery: { mode: 'x' } } }, r); assert.equal(r.statusCode, 400);
  let upd; Store.updateOne = async (q, u) => { upd = u; return { matchedCount: 1 }; };
  Store.findById = () => chain({ mainDelivery: { mode: 'prebook', minDays: 2, maxDays: 4 }, subStores: {} });
  require('../../src/models/ExpressOnlineListing').find = () => chain([]); require('../../src/models/ExpressCategory').find = () => chain([]);
  r = fakeRes(); await avail.ownerSet({ manager: { store: ID(1) }, body: { mainDelivery: { mode: 'prebook', minDays: 2, maxDays: 4 } } }, r);
  assert.deepEqual(upd.$set.mainDelivery, { mode: 'prebook', minDays: 2, maxDays: 4 });
  let all; Store.updateMany = async (q, u) => { all = { q, u }; return {}; };
  Store.find = () => chain([{ mainDelivery: { mode: 'prebook', minDays: 2, maxDays: 4 } }]);
  require('../../src/models/ExpressSubStore').find = () => chain([]);
  r = fakeRes(); await avail.adminSet({ body: { mainDelivery: { mode: 'prebook', minDays: 3 } } }, r);
  assert.deepEqual(all.q, {}); assert.equal(all.u.$set.mainDelivery.minDays, 3);
});

test('AL-01 store alerts also reach the owner/manager login numbers (not only the Team & Alerts list)', async () => {
  const Mgr = require('../../src/models/ExpressStoreManager');
  const sendWA = require('../../src/utils/sendWhatsApp');
  const sent = []; const orig = { t: sendWA.sendTemplateWhatsApp, m: sendWA.sendMetaWhatsApp };
  sendWA.sendTemplateWhatsApp = async (phone) => { sent.push(phone); return { success: true }; };
  sendWA.sendMetaWhatsApp = async (phone) => { sent.push(phone); return { success: true }; };
  process.env.META_WHATSAPP_STATUS_TEMPLATE = 'tpl'; process.env.EXPRESS_WA_ALERTS = 'on';
  Store.findById = () => chain({ name: 'Test', notifyPhones: ['91 98765 43210'] });
  Mgr.find = () => chain([{ phone: '9000000001' }, { phone: '9876543210' }]);   // owner + a duplicate of the alert list number
  const cust = require('../../src/controllers/expressCustomerController');
  await cust.notifyExpressStoreTeam({ store: ID(1), orderId: 'EX1', items: [], pricing: { total: 10 }, deliveryAddress: {}, deliverySlot: { date: '2026-12-29', label: '4 PM - 6 PM' } }, 'new');
  const last10 = [...new Set(sent.map(p => String(p).replace(/\D/g, '').slice(-10)))].sort();
  assert.deepEqual(last10, ['9000000001', '9876543210']);   // owner + alert-list number, de-duplicated
  sendWA.sendTemplateWhatsApp = orig.t; sendWA.sendMetaWhatsApp = orig.m;
});

// ── Manual confirmation + scoped wallet ──
test('CF-01 paid orders stay "placed" until staff confirm; reminders only for paid+unconfirmed', async () => {
  const src = require('fs').readFileSync(require.resolve('../../src/controllers/expressCustomerController'), 'utf8');
  assert.match(src, /order\.orderStatus = 'placed';\n  order\.timeline\.push\(\{ status: 'placed'/);
  assert.match(src, /paymentStatus: 'paid', orderStatus: 'placed'/);
});
test('WL-01 wallet: store credit is spendable only at its own store, general anywhere', async () => {
  const W = require('../../src/models/ExpressWallet'); const svc = require('../../src/services/expressWalletService');
  const doc = { balance: 100, storeCredits: [{ store: 'S1', balance: 50 }], transactions: [] };
  W.findOne = () => chain(doc);
  assert.equal(await svc.getBalance('u1', 'S1'), 150);
  assert.equal(await svc.getBalance('u1', 'S2'), 100);
  assert.equal(await svc.getBalance('u1'), 100);
});
test('HS-01 every product ends up with a valid HSN (entered one kept, otherwise guessed + flagged)', async () => {
  const P = require('../../src/models/ExpressProduct');
  const a = new P({ name: 'Fresh Tomato', unit: 'kg', procurementBaseCost: 10 }); await a.validate();
  assert.match(a.hsnCode, /^\d{4,8}$/); assert.equal(a.hsnAuto, true);
  const b = new P({ name: 'Fresh Tomato', unit: 'kg', procurementBaseCost: 10, hsnCode: '07021000' }); await b.validate();
  assert.equal(b.hsnCode, '07021000'); assert.equal(b.hsnAuto, false);
});
test('DT-01 deliveries view filters by slot date', async () => {
  const { buildOrderFilter } = require('../../src/utils/expressOrderQuery');
  const f = buildOrderFilter({ from: '2026-12-29', to: '2026-12-29', dateBy: 'delivery' });
  // slot date in range, OR no slot date (quick delivery) placed in range
  assert.deepEqual(f.$or[0]['deliverySlot.date'], { $gte: '2026-12-29', $lte: '2026-12-29' }); assert.equal(f.createdAt, undefined);
  assert.ok(f.$or[1].$and[1].createdAt.$gte instanceof Date);
});
