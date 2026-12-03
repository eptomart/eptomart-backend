// Customer sends wallet-credited refunds back to the original payment
const test = require('node:test');
const assert = require('node:assert/strict');
const Wallet = require('../../src/models/ExpressWallet');
const svc = require('../../src/services/expressRefundService');

const order = (over = {}) => ({
  orderId: 'EX-1', _id: 'o1', razorpayPaymentId: 'pay_1', isDemoOrder: false,
  pricing: { total: 200, walletApplied: 0 },
  refunds: [{ amount: 80, mode: 'wallet', status: 'completed', movedToSource: 0 }],
  timeline: [], save: async function () {}, ...over,
});
let bal, txs, rfCalls;
const stubWallet = (balance) => {
  bal = balance; txs = [];
  Wallet.findOne = () => ({ select: () => ({ lean: async () => ({ balance: bal }) }) });
  Wallet.findOneAndUpdate = async (q, u) => { const n = u.$inc.balance; if (bal + (n < 0 ? 0 : 0) < Math.abs(n) && n < 0) return null; bal += n; return { balance: bal }; };
  Wallet.updateOne = async (q, u) => { if (u.$push) txs.push(u.$push.transactions); };
};
const rz = (fail) => ({ payments: { refund: async (id, body) => { rfCalls.push(body); if (fail) throw new Error('bank down'); return { id: 'rfnd_1' }; } } });
const reset = () => { rfCalls = []; };

test('W2S-01 sourceRefundable = wallet credit, capped by card-paid amount', () => {
  assert.equal(svc.sourceRefundable(order()), 80);
  assert.equal(svc.sourceRefundable(order({ pricing: { total: 200, walletApplied: 180 } })), 20); // only ₹20 was paid by card
  assert.equal(svc.sourceRefundable(order({ pricing: { total: 200, walletApplied: 200 } })), 0);  // fully wallet-paid
  assert.equal(svc.sourceRefundable(order({ razorpayPaymentId: null })), 0);                        // nothing to refund to
});
test('W2S-02 moves money: wallet debited, Razorpay refund created, entries updated', async () => {
  reset(); stubWallet(100); const o = order();
  const r = await svc.moveWalletRefundToSource(o, { userId: 'u1', razorpay: rz() });
  assert.equal(r.moved, 80); assert.equal(bal, 20); assert.equal(rfCalls[0].amount, 8000);
  assert.equal(o.refunds[0].movedToSource, 80);
  const src = o.refunds.at(-1); assert.equal(src.mode, 'source'); assert.equal(src.status, 'initiated'); assert.equal(src.fromWallet, true);
  assert.equal(svc.sourceRefundable(o), 0); // cannot be moved twice
});
test('W2S-03 if the wallet balance was already spent, only what is left moves', async () => {
  reset(); stubWallet(30); const o = order();
  const r = await svc.moveWalletRefundToSource(o, { userId: 'u1', razorpay: rz() });
  assert.equal(r.moved, 30); assert.equal(o.refunds[0].movedToSource, 30);
});
test('W2S-04 bank failure puts the money back in the wallet', async () => {
  reset(); stubWallet(100); const o = order();
  await assert.rejects(() => svc.moveWalletRefundToSource(o, { userId: 'u1', razorpay: rz(true) }), (e) => e.statusCode === 502);
  assert.equal(bal, 100); assert.equal(o.refunds.length, 1);
});
test('W2S-05 nothing to move / fully spent wallet are clear errors', async () => {
  reset(); stubWallet(100);
  await assert.rejects(() => svc.moveWalletRefundToSource(order({ refunds: [] }), { userId: 'u1', razorpay: rz() }), (e) => e.statusCode === 400);
  stubWallet(0);
  await assert.rejects(() => svc.moveWalletRefundToSource(order(), { userId: 'u1', razorpay: rz() }), (e) => e.statusCode === 400);
});
test('W2S-06 demo orders are simulated (no gateway call)', async () => {
  reset(); stubWallet(100); const o = order({ isDemoOrder: true });
  const r = await svc.moveWalletRefundToSource(o, { userId: 'u1', razorpay: null });
  assert.equal(r.status, 'completed'); assert.equal(rfCalls.length, 0);
});
