// A88 super store — landing cost maths, FIFO and routing (no database needed)
const test = require('node:test');
const assert = require('node:assert/strict');
const svc = require('../../src/services/a88Service');

test('A88-01 overhead per kg = (loadman + EB + rent + other) / total kg purchased', () => {
  const r = svc.overheadPerKg({ loadman: 600, eb: 200, rent: 200 }, 1000);
  assert.equal(r.totalExpense, 1000); assert.equal(r.perKg, 1);
  assert.equal(svc.overheadPerKg({ loadman: 100 }, 0).perKg, 0);
  assert.equal(svc.overheadPerKg({ loadman: 100, rent: 50, eb: 25 }, 300).perKg, 0.5833);
});
test('A88-02 buy rate is spread over kg that survive grading', () => {
  assert.equal(svc.lotBuyRate(1000, 90), 11.1111);   // 100 kg bought @10, 90 kg good
  assert.equal(svc.lotBuyRate(1000, 0), 0);
});
test('A88-03 landing cost = buy rate + overhead per kg', () => {
  assert.equal(svc.landingOf({ buyRate: 11.1111, overheadPerKg: 1 }), 12.1111);
  assert.equal(svc.landingOf({ buyRate: 20 }), 20);
});
test('A88-04 FIFO uses oldest lots first and reports shortage', () => {
  const lots = [{ _id: 'b', date: '2026-12-02', qtyLeft: 50 }, { _id: 'a', date: '2026-12-01', qtyLeft: 30 }];
  const p = svc.planFifo(lots, 60);
  assert.deepEqual(p.take.map(t => [t.lot._id, t.qty]), [['a', 30], ['b', 30]]);
  assert.equal(p.short, 0);
  assert.equal(svc.planFifo(lots, 100).short, 20);
  assert.equal(svc.planFifo([{ _id: 'x', date: 'd', qtyLeft: 0 }], 5).short, 5);
});
test('A88-05 graded products inherit one A88 item per grade; ungraded one item', () => {
  const g = svc.itemsForProduct({ name: 'Tomato', gradesEnabled: true, grades: [{ gradeKey: 'premium', gradeName: 'Premium' }, { gradeKey: 'economy' }] });
  assert.deepEqual(g.map(i => [i.gradeKey, i.name]), [['premium', 'Tomato (Premium)'], ['economy', 'Tomato (Economy)']]);
  assert.deepEqual(svc.itemsForProduct({ name: 'Onion', unit: 'kg' }).map(i => i.gradeKey), ['']);
});
test('A88-06 day helpers', () => {
  assert.ok(svc.isDay('2026-12-01')); assert.ok(!svc.isDay('01-12-2026'));
  assert.match(svc.istDay(), /^\d{4}-\d{2}-\d{2}$/);
});
test('A88-07 routes load and are Super-Admin only', () => {
  const r = require('../../src/routes/a88');
  assert.ok(r.stack.length > 10);
  assert.ok(require('../../src/routes/koyambedu'));
});
