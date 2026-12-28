// ============================================
// EPTOMART EXPRESS — Customer Wallet
// One wallet per customer for Express. Credited when a store declines an
// item (or cancels) and the customer chose "refund to wallet"; spent at
// Express checkout. Balance is never negative (debits are capped).
// ============================================
const mongoose = require('mongoose');
const { Schema } = mongoose;

const txSchema = new Schema({
  type:     { type: String, enum: ['credit', 'debit'], required: true },
  category: { type: String, enum: ['owner_credit', 'admin_credit', 'item_declined', 'order_cancelled', 'refund_fallback', 'wallet_applied', 'manual_credit', 'manual_debit', 'moved_to_source', 'move_to_source_failed', 'goodwill_credit'], required: true },
  amount:   { type: Number, required: true, min: 0 },
  orderId:  String,                 // human-readable e.g. EX-1A2B3C4D
  orderRef: { type: Schema.Types.ObjectId, ref: 'ExpressOrder' },
  note:     String,
  store:    { type: Schema.Types.ObjectId, ref: 'ExpressStore' },   // set for owner (store-only) credit
  by:       String,                                                 // who added it (admin / owner name)
  balanceAfter: Number,
  at:       { type: Date, default: Date.now },
}, { _id: false });

const expressWalletSchema = new Schema({
  user:    { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
  balance: { type: Number, default: 0, min: 0 },
  // Credit an owner added — spendable ONLY at that owner's store
  storeCredits: { type: [{ _id: false, store: { type: Schema.Types.ObjectId, ref: 'ExpressStore' }, balance: { type: Number, default: 0, min: 0 } }], default: [] },
  transactions: { type: [txSchema], default: [] },
}, { timestamps: true });

module.exports = mongoose.models.ExpressWallet || mongoose.model('ExpressWallet', expressWalletSchema);
