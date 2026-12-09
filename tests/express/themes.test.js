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
test('TH-11 santa-gift: personal single-use coupon per logged-in user; same one on re-tap; none when no gifts', async () => {
  clear('theme:');
  const live = T({ name: 'Xmas', isActive: true, gifts: [{ amount: 50, minOrder: 499 }] });
  Theme.findOne = () => chain(live); Theme.find = () => chain([]);
  const made = []; let existing = null;
  Coupon.findOne = () => chain(existing); Coupon.create = async (d) => { const x = { ...d, _id: 'c' + made.length, usedCount: 0 }; made.push(x); return x; };
  let r = fakeRes(); await c.santaGift({ ip: '9.9.9.1', user: { _id: 'U1' } }, r);
  assert.match(r.body.gift.code, /^SANTA-/); assert.equal(r.body.gift.personal, true);
  assert.equal(made[0].assignedUser, 'U1'); assert.equal(made[0].maxUsage, 1);
  assert.ok(made[0].validTo - Date.now() <= 3 * 3600_000 + 1000);          // one session
  existing = { ...made[0], isActive: true };                                 // tap again → same coupon, none minted
  r = fakeRes(); await c.santaGift({ ip: '9.9.9.1', user: { _id: 'U1' } }, r);
  assert.equal(r.body.gift.code, made[0].code); assert.equal(made.length, 1);
  existing = { ...made[0], isActive: true, validTo: new Date(Date.now() - 1000) };   // expired unused → Santa asks first
  r = fakeRes(); await c.santaGift({ ip: '9.9.9.1', user: { _id: 'U1' } }, r);
  assert.equal(r.body.gift, null); assert.equal(r.body.already, 'expired'); assert.equal(made.length, 1);
  r = fakeRes(); await c.santaGift({ ip: '9.9.9.1', user: { _id: 'U1' }, body: { renew: true } }, r);   // customer said yes
  assert.ok(r.body.gift); assert.equal(made.length, 2);
  existing = { ...made[0], isActive: true, usedCount: 1 };                   // already redeemed → no second gift
  r = fakeRes(); await c.santaGift({ ip: '9.9.9.1', user: { _id: 'U1' } }, r);
  assert.equal(r.body.gift, null); assert.equal(r.body.already, 'used');
  live.gifts = []; existing = null; r = fakeRes(); await c.santaGift({ ip: '9.9.9.2' }, r);
  assert.equal(r.body.gift, null);
});
test('TH-11b logged-out visitor: unbound single-use code, max 3 per IP per hour', async () => {
  clear('theme:');
  Theme.findOne = () => chain(T({ name: 'Xmas', isActive: true, gifts: [{ amount: 25, minOrder: 0 }] })); Theme.find = () => chain([]);
  Coupon.create = async (d) => ({ ...d, _id: 'x', usedCount: 0 });
  let r; const codes = [];
  for (let i = 0; i < 4; i++) { r = fakeRes(); await c.santaGift({ ip: '8.8.8.8' }, r); codes.push(r.body.gift); }
  assert.ok(codes[0] && !codes[0].personal); assert.equal(codes[3], null);
});
test('TH-12 santa-gift is rate limited per IP', async () => {
  Theme.findOne = () => chain(null); Theme.find = () => chain([]);
  let r; for (let i = 0; i < 31; i++) { r = fakeRes(); await c.santaGift({ ip: '9.9.9.3' }, r); }
  assert.equal(r.statusCode, 429);
});
test('TH-13 forUser: personal coupons only match their owner', () => {
  const { forUser } = require('../../src/utils/couponUser');
  assert.equal(forUser(null), null); assert.deepEqual(forUser('U1'), { $in: [null, 'U1'] });
});
