// Custom order report: range, exclusions, item/category filters, totals, exports
const test = require('node:test');
const assert = require('node:assert/strict');
const { chain } = require('../express/helpers');
const Order = require('../../src/models/KoyambeduOrder');
const Product = require('../../src/models/KoyambeduProduct');
const Cat = require('../../src/models/KoyambeduCategory');
const svc = require('../../src/services/koyambeduCustomReportService');

const mk = (id, buyer, items, total, extra = {}) => ({ orderId: id, buyer: { _id: buyer, name: 'C' + buyer, phone: '9' + buyer }, deliveryDate: new Date('2026-12-02T05:00:00Z'), deliverySlot: '9 AM', orderStatus: 'delivered',
  pricing: { deliveryCharge: 50, platformFee: 10, packingLogisticsFee: 0, discount: 5, total }, items, ...extra });
const it = (product, name, qty, price, o = {}) => ({ product, name, unit: 'kg', itemStatus: 'confirmed', confirmedQty: qty, quantity: qty, finalPrice: price, ...o });

test('CR-01 totals, declined skipped, filters passed to the query, by-product rollup', async () => {
  let seen;
  Order.find = (f) => { seen = f; return chain([
    mk('A1', 'u1', [it('p1', 'Tomato', 10, 30), it('p2', 'Mango', 5, 100), it('p1', 'Tomato', 4, 30, { itemStatus: 'declined' })], 900),
    mk('A2', 'u2', [it('p1', 'Tomato', 20, 28)], 615),
  ]); };
  Product.find = () => chain([{ _id: 'p1', category: { name: 'Vegetables' } }, { _id: 'p2', category: { name: 'Fruits' } }]);
  Cat.find = () => chain([]);
  const r = await svc.build({ from: '2026-12-01', to: '2026-12-05', excludeUsers: 'u9' });
  assert.deepEqual(seen.buyer, { $nin: ['u9'] });
  assert.equal(r.totals.orders, 2); assert.equal(r.totals.customers, 2);
  assert.equal(r.totals.itemsValue, 10 * 30 + 500 + 560);       // 1360
  assert.equal(r.totals.delivery, 100); assert.equal(r.totals.orderTotal, 1515);
  const tom = r.byProduct.find(p => p.product === 'Tomato'); assert.equal(tom.qty, 30); assert.equal(tom.value, 860);
  assert.equal(r.byCategory.length, 2); assert.equal(r.byDay[0].value, 1360);
});
test('CR-02 item filter keeps only selected products; validates dates', async () => {
  Order.find = () => chain([mk('A1', 'u1', [it('p1', 'Tomato', 10, 30), it('p2', 'Mango', 5, 100)], 900)]);
  const r = await svc.build({ from: '2026-12-01', to: '2026-12-05', products: 'p2' });
  assert.equal(r.totals.itemsValue, 500); assert.equal(r.lines.length, 1); assert.equal(r.itemFilterApplied, true);
  assert.ok((await svc.build({ from: '2026-12-05', to: '2026-12-01' })).error);
  assert.ok((await svc.build({})).error);
});
test('CR-03 exports: text has totals, xlsx and pdf are non-empty files', async () => {
  Order.find = () => chain([mk('A1', 'u1', [it('p1', 'Tomato', 10, 30)], 355)]);
  const r = await svc.build({ from: '2026-12-01', to: '2026-12-05' });
  assert.match(svc.toText(r), /ORDER TOTAL: ₹355/);
  const x = await svc.toXlsx(r); assert.ok(x.byteLength > 2000);
  const p = await svc.toPdf(r); assert.equal(p.slice(0, 4).toString(), '%PDF');
});
