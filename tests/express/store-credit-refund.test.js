// Store-only credit must come back as store-only credit
const test = require('node:test');
const assert = require('node:assert/strict');
const { chain } = require('./helpers');
const W = require('../../src/models/ExpressWallet');
require('../../src/models/ExpressStoreProduct').findOneAndUpdate = async () => ({});
require('../../src/services/expressStoreMode').isAlwaysInStock = async () => false;
const wallet = require('../../src/services/expressWalletService');
const refund = require('../../src/services/expressRefundService');

let w;
const setWallet = (general, store) => { w = { balance: general, storeCredits: store ? [{ store: 'S1', balance: store }] : [], transactions: [] }; };
W.findOne = () => chain(w);
W.findOneAndUpdate = async (q, u) => { w.balance += u.$inc.balance; return { ...w }; };
W.updateOne = async (q, u) => {
  if (u.$push?.transactions) w.transactions.push(u.$push.transactions);
  if (u.$push?.storeCredits) w.storeCredits.push(u.$push.storeCredits);
  const d = u.$inc?.['storeCredits.$.balance'];
  if (d === undefined) return { matchedCount: 1, modifiedCount: 1 };
  const c = w.storeCredits.find((x) => x.store === (q['storeCredits.store'] || q.storeCredits?.$elemMatch.store));
  if (c) c.balance += d;
  return { matchedCount: c ? 1 : 0, modifiedCount: c ? 1 : 0 };
};
// total 500: Rice 200 + Dal 300
const order = async (walletApplied, over = {}) => {
  if (walletApplied) assert.equal(await wallet.debitUpTo('U1', walletApplied, 'wallet_applied', { orderId: 'E1', storeId: 'S1' }), walletApplied);
  return { orderId: 'E1', _id: 'o1', store: 'S1', buyer: 'U1', paymentStatus: 'paid', orderStatus: 'placed', refundPreference: 'wallet', razorpayPaymentId: 'pay_1',
    items: [{ _id: 'rice', name: 'Rice', lineTotal: 200, quantity: 1 }, { _id: 'dal', name: 'Dal', lineTotal: 300, quantity: 1 }],
    pricing: { total: 500, walletApplied, refundedAmount: 0 }, refunds: [], timeline: [], save: async () => {}, ...over };
};
const decline = (o, id, razorpay) => refund.declineItems(o, { itemIds: [id], actorName: 'R', razorpay });
const store = () => w.storeCredits[0]?.balance || 0;

test('SC-01 paid fully with store credit → refund is usable only at that store', async () => {
  setWallet(0, 500); const o = await order(500); const r = await decline(o, 'rice');
  assert.equal(r.toStoreCredit, 200); assert.equal(store(), 200); assert.equal(w.balance, 0);
  assert.equal(await wallet.getBalance('U1', 'S2'), 0);
  await decline(o, 'dal'); assert.equal(store(), 500); assert.equal(w.balance, 0);
});
test('SC-02 mixed wallet: general money first, then store credit, never more than was used', async () => {
  setWallet(300, 200); const o = await order(500);
  await decline(o, 'rice'); assert.equal(w.balance, 200); assert.equal(store(), 0);
  await decline(o, 'dal'); assert.equal(w.balance, 300); assert.equal(store(), 200);
});
test('SC-03 card + store credit: card money goes to the card first; only card money can be moved to the bank', async () => {
  const rz = { payments: { refund: async () => ({ id: 'rf' }) } };
  setWallet(0, 400); let o = await order(400, { refundPreference: 'source' }); const r = await decline(o, 'rice', rz);
  assert.equal(r.toSource, 100); assert.equal(r.toStoreCredit, 100); assert.equal(w.balance, 0); assert.equal(store(), 100);
  setWallet(0, 400); o = await order(400); await decline(o, 'rice');
  assert.equal(w.balance, 100); assert.equal(store(), 100); assert.equal(refund.sourceRefundable(o), 100);
});
test('SC-04 no store credit used → general wallet, exactly as before', async () => {
  setWallet(500, 0); const o = await order(500); const r = await decline(o, 'rice');
  assert.equal(r.toStoreCredit, 0); assert.equal(w.balance, 200); assert.equal(o.refunds.length, 1);
});
test('SC-05 abandoned checkout returns each kind of money where it came from', async () => {
  setWallet(100, 200); await order(300); assert.equal(w.balance, 0); assert.equal(store(), 0);
  await wallet.reverseDebit('U1', 'S1', 300, { orderId: 'E1', note: 'x' });
  assert.equal(w.balance, 100); assert.equal(store(), 200);
});
