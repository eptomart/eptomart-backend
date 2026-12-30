// ============================================
// EPTOMART EXPRESS — Daily settlement (one per store per IST day)
// The statement of what Eptomart owes a store for that day. Its `lines` are the ledger: what an order has already
// been settled for is always the sum of its lines, so one insert records everything and nothing can be paid twice.
// Amounts are signed from the store's side: credits are positive, deductions negative.
// ============================================
const mongoose = require('mongoose');
const { Schema } = mongoose;

const amounts = {
  gross:    { type: Number, default: 0 },   // order value the customer paid for this store's goods + delivery (after coupons)
  refunds:  { type: Number, default: 0 },   // declined / cancelled items returned to the customer (wallet or original payment)
  goodwill: { type: Number, default: 0 },   // automatic wallet credit for items the customer marked not fresh
  credits:  { type: Number, default: 0 },   // wallet money the store owner gave a customer
  fee:      { type: Number, default: 0 },   // Eptomart platform fee
  gateway:  { type: Number, default: 0 },   // Razorpay charge
  net:      { type: Number, default: 0 },
};

const settlementSchema = new Schema({
  store:   { type: Schema.Types.ObjectId, ref: 'ExpressStore', required: true },
  dateISO: { type: String, required: true },              // 'YYYY-MM-DD', Indian time
  lines: [{
    _id: false,
    kind:    { type: String, enum: ['order', 'adjustment', 'owner_credit'], required: true },
    order:   { type: Schema.Types.ObjectId, ref: 'ExpressOrder' },
    orderId: String,
    state:   String,                                      // order status these amounts were worked out for
    feePct:  Number,                                      // fee actually charged, after the store's discount
    note:    String,
    ...amounts,
  }],
  totals:     amounts,
  orderCount: { type: Number, default: 0 },
  feePct:      { type: Number, default: 10 },              // the store's fee terms on that day
  discountPct: { type: Number, default: 0 },
  broughtForward: { type: Number, default: 0 },            // ≤ 0: what the store still owed from the day before
  payable:        { type: Number, default: 0 },            // max(0, net + broughtForward)
  carryForward:   { type: Number, default: 0 },            // ≤ 0: taken from the next day's payout
  status: { type: String, enum: ['pending', 'paid', 'nothing_due'], default: 'pending' },
  paid:   { at: Date, by: String, mode: String, reference: String },
}, { timestamps: true });

settlementSchema.index({ store: 1, dateISO: 1 }, { unique: true });
settlementSchema.index({ status: 1, dateISO: -1 });
settlementSchema.index({ 'lines.order': 1 });

module.exports = mongoose.models.ExpressSettlement || mongoose.model('ExpressSettlement', settlementSchema);
