// Express payment sync: an order whose payment succeeded but whose app never called verify-payment is confirmed by asking Razorpay.
const test = require('node:test'); const assert = require('node:assert/strict');
process.env.RAZORPAY_KEY_ID = 'k'; process.env.RAZORPAY_KEY_SECRET = 's';
const ctrl = require('../../src/controllers/expressCustomerController');
const ExpressOrder = require('../../src/models/ExpressOrder');

const mkOrder = (over = {}) => ({ _id: 'O1', orderId: 'EX-1', paymentStatus: 'pending', razorpayOrderId: 'order_X', isDemoOrder: false, ...over });

test('PS-01 paid order is returned as-is, Razorpay not called', async () => {
  let called = false; const rz = { orders: { fetchPayments: async () => { called = true; return { items: [] }; } } };
  const r = await ctrl.syncExpressPayment(mkOrder({ paymentStatus: 'paid' }), rz);
  assert.equal(r.status, 'paid'); assert.equal(called, false);
});
test('PS-02 no payment yet → stays pending; a failed attempt reports failed', async () => {
  let r = await ctrl.syncExpressPayment(mkOrder(), { orders: { fetchPayments: async () => ({ items: [] }) } });
  assert.equal(r.status, 'pending');
  r = await ctrl.syncExpressPayment(mkOrder(), { orders: { fetchPayments: async () => ({ items: [{ id: 'p', status: 'failed' }] }) } });
  assert.equal(r.status, 'failed');
});
test('PS-03 authorised-but-not-captured payment is captured, then the order is confirmed', async () => {
  let captured = null; const fresh = { ...mkOrder(), pricing: { total: 100 }, timeline: [], items: [], save: async () => {} };
  ExpressOrder.findById = async () => fresh;
  const rz = { orders: { fetchPayments: async () => ({ items: [{ id: 'pay_1', status: 'authorized', amount: 10000, currency: 'INR' }] }) },
    payments: { capture: async (id, amt) => { captured = [id, amt]; return { id, status: 'captured' }; } } };
  const r = await ctrl.syncExpressPayment(mkOrder(), rz).catch(e => ({ err: e }));
  assert.deepEqual(captured, ['pay_1', 10000]);
  // confirmExpressPayment touches many models; reaching it (paid flag set on the order) is what we assert
  assert.equal(fresh.paymentStatus, 'paid'); assert.equal(fresh.razorpayPaymentId, 'pay_1');
});
test('PS-04 demo / wallet orders are never sent to Razorpay', async () => {
  let called = false; const rz = { orders: { fetchPayments: async () => { called = true; return { items: [] }; } } };
  await ctrl.syncExpressPayment(mkOrder({ razorpayOrderId: 'wallet_EX-1' }), rz); await ctrl.syncExpressPayment(mkOrder({ isDemoOrder: true }), rz);
  assert.equal(called, false);
});
