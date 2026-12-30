// Express customer wallet: atomic credit / capped debit. Never goes negative.
//
// Two kinds of money live in one wallet:
//   • general balance  — universal: refunds, goodwill and admin top-ups; spendable at ANY Express store.
//   • store credits    — added by a store OWNER for a customer; spendable ONLY at that owner's store.
// A debit at store S uses S's store credit first, then the general balance.
const ExpressWallet = require('../models/ExpressWallet');

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const sid = (s) => (s ? String(s) : null);

async function getView(userId) {
  const w = await ExpressWallet.findOne({ user: userId }).lean();
  return { general: r2(w?.balance || 0), storeCredits: (w?.storeCredits || []).filter(c => c.balance > 0).map(c => ({ store: c.store, balance: r2(c.balance) })), transactions: w?.transactions || [] };
}

// Spendable at `storeId` (general + that store's own credit). Without a store: general only.
async function getBalance(userId, storeId) {
  const v = await getView(userId);
  const own = storeId ? v.storeCredits.find(c => sid(c.store) === sid(storeId))?.balance || 0 : 0;
  return r2(v.general + own);
}

async function credit(userId, amount, category, { orderId, orderRef, note, by } = {}) {
  const amt = r2(amount);
  if (!(amt > 0)) return null;
  const doc = await ExpressWallet.findOneAndUpdate(
    { user: userId }, { $inc: { balance: amt }, $setOnInsert: { user: userId } }, { upsert: true, new: true }
  );
  await ExpressWallet.updateOne({ user: userId }, { $push: { transactions: { type: 'credit', category, amount: amt, orderId, orderRef, note, by, balanceAfter: r2(doc.balance), at: new Date() } } });
  return r2(doc.balance);
}

// Credit that only `storeId` can spend (owner top-up).
async function creditStore(userId, storeId, amount, category, { orderId, orderRef, note, by } = {}) {
  const amt = r2(amount);
  if (!(amt > 0)) return null;
  await ExpressWallet.updateOne({ user: userId }, { $setOnInsert: { user: userId } }, { upsert: true });
  const bumped = await ExpressWallet.updateOne({ user: userId, 'storeCredits.store': storeId }, { $inc: { 'storeCredits.$.balance': amt } });
  if (!bumped.matchedCount && !bumped.n) await ExpressWallet.updateOne({ user: userId, 'storeCredits.store': { $ne: storeId } }, { $push: { storeCredits: { store: storeId, balance: amt } } });
  await ExpressWallet.updateOne({ user: userId }, { $push: { transactions: { type: 'credit', category, amount: amt, orderId, orderRef, store: storeId, note, by, at: new Date() } } });
  return amt;
}

// Debit up to `amount` (whatever is available at this store). Returns the amount actually debited.
async function debitUpTo(userId, amount, category, { orderId, orderRef, note, storeId } = {}) {
  let want = r2(amount);
  if (!(want > 0)) return 0;
  let taken = 0;
  // 1) this store's own credit
  if (storeId) {
    for (let attempt = 0; attempt < 3 && want > 0; attempt++) {
      const w = await ExpressWallet.findOne({ user: userId }).select('storeCredits').lean();
      const bal = r2((w?.storeCredits || []).find(c => sid(c.store) === sid(storeId))?.balance || 0);
      const take = r2(Math.min(bal, want));
      if (!(take > 0)) break;
      const upd = await ExpressWallet.updateOne({ user: userId, storeCredits: { $elemMatch: { store: storeId, balance: { $gte: take } } } }, { $inc: { 'storeCredits.$.balance': -take } });
      if (upd.modifiedCount || upd.nModified) {
        await ExpressWallet.updateOne({ user: userId }, { $push: { transactions: { type: 'debit', category, amount: take, orderId, orderRef, store: storeId, note: `${note || ''} (store credit)`.trim(), at: new Date() } } });
        taken = r2(taken + take); want = r2(want - take); break;
      }
    }
  }
  // 2) general balance
  for (let attempt = 0; attempt < 3 && want > 0; attempt++) {
    const w = await ExpressWallet.findOne({ user: userId }).select('balance').lean();
    const take = r2(Math.min(r2(w?.balance || 0), want));
    if (!(take > 0)) break;
    const doc = await ExpressWallet.findOneAndUpdate({ user: userId, balance: { $gte: take } }, { $inc: { balance: -take } }, { new: true });
    if (doc) {
      await ExpressWallet.updateOne({ user: userId }, { $push: { transactions: { type: 'debit', category, amount: take, orderId, orderRef, note, balanceAfter: r2(doc.balance), at: new Date() } } });
      taken = r2(taken + take); want = r2(want - take); break;
    }
  }
  return taken;
}

// How much of an order was paid with store-only credit (from the wallet's own history, so it also works for older orders).
async function storeCreditUsed(userId, orderId, storeId) {
  const w = await ExpressWallet.findOne({ user: userId }).select('transactions').lean();
  return r2((w?.transactions || []).filter((t) => t.type === 'debit' && t.category === 'wallet_applied' && t.store && sid(t.store) === sid(storeId) && t.orderId === orderId)
    .reduce((a, t) => a + (t.amount || 0), 0));
}

// Undo a checkout debit: each kind of money goes back where it came from.
async function reverseDebit(userId, storeId, amount, meta) {
  const toStore = r2(Math.min(amount, await storeCreditUsed(userId, meta.orderId, storeId)));
  if (toStore > 0) await creditStore(userId, storeId, toStore, 'refund_fallback', meta);
  const rest = r2(amount - toStore);
  if (rest > 0) await credit(userId, rest, 'refund_fallback', meta);
}

module.exports = { getBalance, getView, credit, creditStore, debitUpTo, storeCreditUsed, reverseDebit, r2 };
