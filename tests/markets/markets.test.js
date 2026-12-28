process.env.MULTI_MARKET = 'on';
const test = require('node:test');
const assert = require('node:assert/strict');
require('../../src/utils/marketScopeInstaller');   // before models
const mongoose = require('mongoose');
const { runWithMarket, bypassMarket } = require('../../src/utils/marketContext');
const Category = require('../../src/models/KoyambeduCategory');
const Settings = require('../../src/models/KoyambeduSettings');
const Wallet = require('../../src/models/KoyambeduWallet');
const Cart = require('../../src/models/KoyambeduCart');

const A = new mongoose.Types.ObjectId(), B = new mongoose.Types.ObjectId();
const execPre = (Model, hook, ctx) => new Promise((res, rej) => Model.schema.s.hooks.execPre(hook, ctx, [], (e) => (e ? rej(e) : res())));
const pre = async (Model, hook, q) => { await execPre(Model, hook, q); return q.getFilter(); };

test('MK-01 default market sees its own + legacy (no market) documents', async () => {
  const q = Category.find({ name: 'x' });
  const f = await runWithMarket({ marketId: A, isDefault: true }, () => pre(Category, 'find', q));
  assert.deepEqual(f.$and[1], { market: { $in: [A, null] } });
});
test('MK-02 other market sees only its own documents', async () => {
  const f = await runWithMarket({ marketId: B, isDefault: false }, () => pre(Category, 'find', Category.find({})));
  assert.deepEqual(f, { market: B });
});
test('MK-03 no context / bypass → no filtering (jobs, all-market reports)', async () => {
  assert.deepEqual(await pre(Category, 'find', Category.find({ a: 1 })), { a: 1 });
  const f = await runWithMarket({ bypass: true }, () => pre(Category, 'find', Category.find({ a: 1 })));
  assert.deepEqual(f, { a: 1 });
});
test('MK-04 new documents are stamped with the current market', async () => {
  const d = new Category({ name: 'Leafy' });
  await runWithMarket({ marketId: B, isDefault: false }, () => d.validate());
  assert.equal(String(d.market), String(B));
});
test('MK-05 singleton settings get a per-market key; default market keeps the plain key', async () => {
  const f = await runWithMarket({ marketId: B, isDefault: false }, () => pre(Settings, 'findOne', Settings.findOne({ key: 'global' })));
  assert.equal(f.$and[0].key, `global@${B}`);
  const g = await runWithMarket({ marketId: A, isDefault: true }, () => pre(Settings, 'findOne', Settings.findOne({ key: 'global' })));
  assert.equal(g.$and[0].key, 'global');
  const d = new Settings({}); await runWithMarket({ marketId: B, isDefault: false }, () => d.validate());
  assert.equal(d.key, `global@${B}`);
});
test('MK-06 the wallet stays global (usable in every market)', async () => {
  const f = await runWithMarket({ marketId: B, isDefault: false }, () => pre(Wallet, 'findOne', Wallet.findOne({ user: B })));
  assert.deepEqual(f, { user: B });
});
test('MK-07 aggregate gets a leading $match', async () => {
  const agg = Category.aggregate([{ $group: { _id: null } }]);
  await runWithMarket({ marketId: B, isDefault: false }, () => execPre(Category, 'aggregate', agg));
  assert.deepEqual(agg.pipeline()[0], { $match: { market: B } });
});
test('MK-08 per-market uniqueness: one cart per user PER market', () => {
  const idx = Cart.schema.indexes().find(([k]) => k.user === 1);
  assert.deepEqual(idx[0], { market: 1, user: 1 });
});
test('MK-09 an explicit market in the filter is respected (cross-market lookups)', async () => {
  const f = await runWithMarket({ marketId: B, isDefault: false }, () => pre(Category, 'find', Category.find({ market: A })));
  assert.deepEqual(f, { market: A });
});
