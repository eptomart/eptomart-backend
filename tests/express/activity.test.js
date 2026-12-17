// Express customer activity (super admin): per-user rows with cart dates, filters
const test = require('node:test'); const assert = require('node:assert/strict');
const { chain, fakeRes } = require('./helpers');
const Act = require('../../src/models/ExpressActivity'); const Cart = require('../../src/models/ExpressCart'); const Order = require('../../src/models/ExpressOrder');
const User = require('../../src/models/User'); const Store = require('../../src/models/ExpressStore');
const svc = require('../../src/services/expressActivityService'); const ctrl = require('../../src/controllers/expressActivityController');
const ID = (n) => String(n).padStart(24, '0');

test('EA-01 users: merges browsing, cart (with added dates) and orders; cart-only users included', async () => {
  const d = new Date('2026-12-16T10:00:00Z');
  Act.aggregate = async () => [{ _id: ID(1), events: 5, last: d, first: d, stores: [ID(9)], pages: 3, views: 1, searches: 1 }];
  Cart.find = () => chain([{ user: ID(2), store: ID(9), updatedAt: d, items: [{ name: 'Tomato', quantity: 2, unit: 'kg', price: 40, addedAt: new Date('2026-12-15T08:00:00Z') }] }]);
  Order.aggregate = async () => [{ _id: ID(1), n: 2, total: 500, last: d }];
  Store.find = () => chain([{ _id: ID(9), name: 'Anna Nagar' }]);
  User.find = () => chain([{ _id: ID(1), name: 'Asha', phone: '999', addresses: [{ isDefault: true, city: 'Chennai', pincode: '600040' }] }, { _id: ID(2), name: 'Ravi', phone: '888' }]);
  let r = await svc.users({ from: '2026-12-10', to: '2026-12-17' });
  assert.equal(r.users.length, 2);
  const asha = r.users.find(u => u.name === 'Asha'), ravi = r.users.find(u => u.name === 'Ravi');
  assert.equal(asha.pageViews, 3); assert.deepEqual(asha.stores, ['Anna Nagar']); assert.equal(asha.orders.count, 2); assert.equal(asha.city, 'Chennai');
  assert.equal(ravi.cart.itemCount, 1); assert.equal(ravi.cart.value, 80); assert.ok(ravi.cart.items[0].addedAt);   // date added to cart
  r = await svc.users({ hasCart: '1' }); assert.deepEqual(r.users.map(u => u.name), ['Ravi']);
});
test('EA-02 location / search filter that matches nobody returns an empty list', async () => {
  User.find = () => chain([]); Order.distinct = async () => [];
  const r = await svc.users({ location: 'Nowhere' }); assert.deepEqual(r.users, []);
});
test('EA-03 tracking only accepts known event types and never fails the request', async () => {
  let made; Act.create = async (d) => (made = d);
  let res = fakeRes(); await ctrl.track({ user: { _id: ID(1) }, headers: { 'user-agent': 'iPhone' }, body: { type: 'hack' } }, res); assert.equal(res.body.success, false);
  res = fakeRes(); await ctrl.track({ user: { _id: ID(1) }, headers: { 'user-agent': 'iPhone' }, body: { type: 'search', query: 'flowers', storeId: ID(9) } }, res);
  assert.equal(res.body.success, true); assert.equal(made.query, 'flowers'); assert.equal(made.device, 'mobile');
});
