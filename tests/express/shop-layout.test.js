// Store shop layout (owner / admin)
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeRes, chain } = require('./helpers');
const Store = require('../../src/models/ExpressStore');
const owner = require('../../src/controllers/expressOwnerController');

let upd;
const setup = () => { upd = null; Store.findById = () => chain({ shopLayout: { view: 'list', categoryOrder: ['Fruits'] } });
  Store.findByIdAndUpdate = (id, u) => { upd = u; return chain({ shopLayout: { view: 'grid', columns: 3, categoryStyle: 'sections', categoryOrder: ['B', 'A'], hiddenCategories: [] } }); }; };
const set = async (body) => { const r = fakeRes(); await owner.setShopLayout({ manager: { store: 's1', name: 'O' }, body }, r); return r; };

test('LAY-01 defaults filled in when nothing saved', async () => {
  setup(); const r = fakeRes(); await owner.getShopLayout({ manager: { store: 's1' } }, r);
  assert.equal(r.body.layout.view, 'list'); assert.equal(r.body.layout.columns, 2); assert.equal(r.body.layout.categoryStyle, 'chips');
});
test('LAY-02 valid changes are saved (dedupes + trims category names)', async () => {
  setup(); const r = await set({ view: 'grid', columns: 3, categoryStyle: 'sections', categoryOrder: [' B ', 'A', 'B'], hiddenCategories: ['Z'] });
  assert.equal(r.body.success, true);
  assert.deepEqual(upd.$set['shopLayout.categoryOrder'], ['B', 'A']); assert.equal(upd.$set['shopLayout.columns'], 3);
});
test('LAY-03 invalid values rejected', async () => {
  setup(); for (const bad of [{ view: 'masonry' }, { columns: 5 }, { categoryStyle: 'x' }, {}]) assert.equal((await set(bad)).statusCode, 400);
});
