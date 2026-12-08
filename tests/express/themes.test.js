// Festival themes: validation, manual > scheduled resolution, single active
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeRes, chain } = require('./helpers');
const Theme = require('../../src/models/AppTheme');
const c = require('../../src/controllers/themeController');
const { clear } = require('../../src/utils/ttlCache');

const T = (o) => ({ _id: 't' + Math.random(), name: 'X', primary: '#d32f2f', accent: '#2e7d32', dark: '#102a43', banner: { enabled: true, text: 'Hi', link: '' }, effect: 'snow', ...o });

test('TH-01 manual theme wins over a scheduled one', async () => {
  clear('theme:');
  Theme.findOne = () => chain(T({ name: 'Manual', isActive: true }));
  Theme.find = () => chain([T({ name: 'Scheduled' })]);
  const r = fakeRes(); await c.getActive({}, r);
  assert.equal(r.body.theme.name, 'Manual'); assert.equal(r.body.theme.effect, 'snow');
});
test('TH-02 scheduled theme applies when nothing is manually active; none → null', async () => {
  clear('theme:');
  Theme.findOne = () => chain(null); Theme.find = () => chain([T({ name: 'Pongal' })]);
  let r = fakeRes(); await c.getActive({}, r); assert.equal(r.body.theme.name, 'Pongal');
  clear('theme:'); Theme.find = () => chain([]);
  r = fakeRes(); await c.getActive({}, r); assert.equal(r.body.theme, null);
});
test('TH-03 public shape hides admin-only fields and empty banners', async () => {
  clear('theme:'); Theme.findOne = () => chain(T({ createdBy: 'secret', banner: { enabled: true, text: '' } }));
  const r = fakeRes(); await c.getActive({}, r);
  assert.equal(r.body.theme.createdBy, undefined); assert.equal(r.body.theme.banner.enabled, false);
});
test('TH-04 create validates colours, effect and schedule', async () => {
  const mk = async (body) => { const r = fakeRes(); await c.create({ body, user: { name: 'A' } }, r); return r; };
  assert.equal((await mk({ name: '' })).statusCode, 400);
  assert.equal((await mk({ name: 'X', primary: 'red' })).statusCode, 400);
  assert.equal((await mk({ name: 'X', effect: 'lasers' })).statusCode, 400);
  assert.equal((await mk({ name: 'X', autoApply: true })).statusCode, 400);                                  // needs dates
  assert.equal((await mk({ name: 'X', startAt: '2026-12-26', endAt: '2026-12-20' })).statusCode, 400);      // end before start
  Theme.create = async (d) => ({ _id: 't1', ...d });
  assert.equal((await mk({ name: 'Christmas', primary: '#d32f2f', effect: 'snow' })).statusCode, 201);
});
test('TH-05 activate switches every other theme off', async () => {
  let off; const t = { _id: 't1', isActive: false, save: async function () { return this; } };
  Theme.findById = async () => t; Theme.updateMany = async (q, u) => { off = { q, u }; };
  const r = fakeRes(); await c.activate({ params: { id: 't1' } }, r);
  assert.equal(t.isActive, true); assert.deepEqual(off.u, { $set: { isActive: false } });
});
test('TH-06 festive properties (badge, logo emoji, ornament, lights, icon tint, green replacement) are saved and public', async () => {
  const mk = async (body) => { const r = fakeRes(); await c.create({ body, user: { name: 'A' } }, r); return r; };
  assert.equal((await mk({ name: 'X', secondary: 'green' })).statusCode, 400);
  let saved; Theme.create = async (d) => { saved = d; return { _id: 't2', ...d }; };
  assert.equal((await mk({ name: 'Xmas', badge: '🎄 Holiday Season', logoEmoji: '🎅', ornament: '⭐', lights: true, iconTint: true, secondary: '#2e7d32' })).statusCode, 201);
  assert.equal(saved.badge, '🎄 Holiday Season'); assert.equal(saved.lights, true); assert.equal(saved.secondary, '#2e7d32');
  clear('theme:'); Theme.findOne = () => chain(T(saved));
  const r = fakeRes(); await c.getActive({}, r);
  assert.equal(r.body.theme.logoEmoji, '🎅'); assert.equal(r.body.theme.ornament, '⭐'); assert.equal(r.body.theme.iconTint, true);
});

// ── Santa gifts ──
const Coupon = require('../../src/models/EptoFreshCoupon');
test('TH-10 gifts: max 5, flat amount validated', async () => {
  const six = Array.from({ length: 6 }, () => ({ amount: 10 }));
  let r = fakeRes(); await c.create({ body: { name: 'X', primary: '#d32f2f', accent: '#2e7d32', dark: '#102a43', gifts: six }, user: {} }, r);
  assert.equal(r.statusCode, 400);
  r = fakeRes(); await c.create({ body: { name: 'X', primary: '#d32f2f', accent: '#2e7d32', dark: '#102a43', gifts: [{ amount: 0 }] }, user: {} }, r);
  assert.equal(r.statusCode, 400);
});
test('TH-11 santa-gift hands out one live, unexhausted gift; none when theme has no gifts', async () => {
  clear('theme:');
  const live = T({ name: 'Xmas', isActive: true, gifts: [{ amount: 50, minOrder: 499, code: 'SANTA-AAAAA', couponId: 'c1' }, { amount: 25, minOrder: 0, code: 'SANTA-BBBBB', couponId: 'c2' }] });
  Theme.findOne = () => chain(live); Theme.find = () => chain([]);
  const future = new Date(Date.now() + 864e5);
  Coupon.find = () => chain([{ _id: 'c1', validTo: future, usedCount: 300, maxUsage: 300 }, { _id: 'c2', validTo: future, usedCount: 1, maxUsage: 300 }]);
  let r = fakeRes(); await c.santaGift({ ip: '9.9.9.1' }, r);
  assert.equal(r.body.gift.code, 'SANTA-BBBBB'); assert.match(r.body.gift.label, /Flat ₹25/);   // c1 is exhausted
  live.gifts = []; r = fakeRes(); await c.santaGift({ ip: '9.9.9.2' }, r);
  assert.equal(r.body.gift, null);
});
test('TH-12 santa-gift is rate limited per IP', async () => {
  Theme.findOne = () => chain(null); Theme.find = () => chain([]);
  let r; for (let i = 0; i < 31; i++) { r = fakeRes(); await c.santaGift({ ip: '9.9.9.3' }, r); }
  assert.equal(r.statusCode, 429);
});
