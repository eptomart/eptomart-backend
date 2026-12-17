const test = require('node:test'); const assert = require('node:assert/strict');
const { chain } = require('../express/helpers');
const Koy = require('../../src/models/KoyambeduProduct'); const Main = require('../../src/models/Product'); const Store = require('../../src/models/ExpressStore');
const svc = require('../../src/services/unifiedSearch');

test('US-01 Tamil/Tanglish match KBD items; absent item returns similar; pool loads once', async () => {
  let koyCalls = 0;
  Koy.find = () => { koyCalls++; return chain([{ _id: 'k1', name: 'Tomato', nameTamil: 'தக்காளி', tags: [], currentPrice: 30 }, { _id: 'k2', name: 'Rose', tags: [], currentPrice: 80 }, { _id: 'k3', name: 'Jasmine', tags: [], currentPrice: 90 }]); };
  Main.find = () => chain([{ _id: 'm1', name: 'Samsung Phone', slug: 'sp', tags: [], price: 9999 }]);
  Store.find = () => chain([]);
  svc._resetIndex();
  let r = await svc.unifiedSearch('தக்காளி');
  assert.equal(r.results[0].name, 'Tomato');
  r = await svc.unifiedSearch('thakkali'); assert.equal(r.results[0].name, 'Tomato');
  r = await svc.unifiedSearch('flowers'); assert.deepEqual(r.results.map(x => x.name).sort(), ['Jasmine', 'Rose']);
  r = await svc.unifiedSearch('dahlia'); assert.equal(r.results.length, 0); assert.ok(r.suggestions.length > 0);   // similar flowers offered
  assert.equal(koyCalls, 1);   // later searches never hit the database
});
