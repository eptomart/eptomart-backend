// ============================================
// EPTOMART EXPRESS — Order Model
// Mirrors the FruitBasketOrder pattern (its own standalone Razorpay
// create/verify flow — see fruitBasketController.js for the reference
// implementation this was modeled on). Completely isolated from every
// other vertical's order model/collection.
// ============================================
const mongoose = require('mongoose');
const { Schema } = mongoose;

const expressOrderSchema = new Schema({
  orderId: { type: String, required: true, unique: true },
  buyer: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  store: { type: Schema.Types.ObjectId, ref: 'ExpressStore', required: true },

  // Every sub-store the order touches (a mixed cart stays ONE order/payment/delivery; lines carry their sub-store)
  subStoreIds: { type: [{ type: Schema.Types.ObjectId, ref: 'ExpressSubStore' }], default: undefined, index: true },

  items: [{
    product:   { type: Schema.Types.ObjectId, ref: 'ExpressProduct', required: true },
    name:      String,
    unit:      String,
    subStore:     { type: Schema.Types.ObjectId, ref: 'ExpressSubStore', default: null },   // snapshot at order time
    subStoreName: { type: String, default: null },
    unitPrice: Number,
    quantity:  Number,
    lineTotal: Number,
    // Store/owner/manager can decline a line (e.g. out of stock). Declined
    // lines are kept for the record + invoice, but not charged or supplied.
    status:        { type: String, enum: ['active', 'declined'], default: 'active' },
    declineReason: { type: String, default: null },
    declineCode:   { type: String, enum: ['out_of_stock', 'quality', 'other', null], default: null },
    declinedAt:    { type: Date, default: null },
    declinedBy:    { type: String, default: null },
    refundAmount:  { type: Number, default: 0 },   // this line's refund (incl. its share of coupon)
    // What the customer wants if THIS line can't be supplied (falls back to order.substitutionPref)
    substitution:  { type: String, enum: ['similar', 'call', 'remove', null], default: null },
  }],
  checkoutGroup: { type: String, default: null },          // 'main' or a sub-store id when the cart was split into separate checkouts
  substitutionPref: { type: String, enum: ['similar', 'call', 'remove'], default: 'call' },
  deliveryInstructions: { type: [String], default: [] },   // quick chips: leave_at_door, call_before, no_bell…
  deliveryNote: { type: String, default: '' },
  // Post-delivery feedback (see expressExperienceService.rateOrder)
  rating: {
    delivery: { type: Number, min: 1, max: 5, default: null },
    items:    [{ product: { type: Schema.Types.ObjectId, ref: 'ExpressProduct' }, fresh: Boolean }],
    comment:  { type: String, default: '' },
    creditGiven: { type: Number, default: 0 },
    at: { type: Date, default: null },
  },

  deliveryAddress: {
    name: String,
    phone: String,
    addressLine: String,
    city: String,
    pincode: String,
    lat: Number,
    lng: Number,
    landmark: String,
  },

  pricing: {
    subtotal:       { type: Number, default: 0 },
    deliveryFee:    { type: Number, default: 0 },
    // Flat global platform fee charged to the customer at checkout (see
    // ExpressMarginConfig.platformFeeAmount) — snapshotted here so a later
    // change to the global setting never rewrites what this customer was
    // actually charged.
    platformFee:    { type: Number, default: 0 },
    couponCode:     { type: String, default: null },
    couponDiscount: { type: Number, default: 0 },
    total:          { type: Number, default: 0 },
    // ── Profit/P&L fields (section: bill-wise + overall store profit) ──
    // itemsProcurementCost is a snapshot of what this order's items cost
    // Express to procure, computed at order time from each ExpressProduct's
    // procurementBaseCost — never recomputed later even if that cost
    // changes, so historical P&L stays accurate. transportCharge and
    // packingCharge are entered by the admin per order/bill (this order's
    // actual delivery-partner and packing cost), not auto-calculated.
    // razorpayFee is Razorpay's own cut, auto-computed from the standard
    // ~2% + GST rate on online (non-demo, non-COD) payments only.
    itemsProcurementCost: { type: Number, default: 0 },
    transportCharge:      { type: Number, default: null },
    packingCharge:         { type: Number, default: null },
    razorpayFee:           { type: Number, default: 0 },
    // Part of `total` paid from the customer's Express wallet (the rest went
    // through Razorpay), and the cumulative amount refunded for declined items.
    walletApplied:         { type: Number, default: 0 },
    walletDebited:         { type: Boolean, default: false },
    refundedAmount:        { type: Number, default: 0 },
  },
  // Where money goes if a store declines an item: 'wallet' (instant) or
  // 'source' (back to the original payment method). Customer's choice.
  refundPreference: { type: String, enum: ['wallet', 'source'], default: 'wallet' },
  refunds: [{
    amount:   Number,
    mode:     { type: String, enum: ['wallet', 'source'] },
    status:   { type: String, enum: ['completed', 'initiated', 'failed'], default: 'completed' },
    razorpayRefundId: String,
    reason:   String,
    itemNames: [String],
    fallbackToWallet: { type: Boolean, default: false },
    movedToSource: { type: Number, default: 0 },          // wallet-credited amount the customer later sent to the original payment
    storeCredit: { type: Boolean, default: false },       // returned as store-only credit, because store-only credit paid for it
    fromWallet: { type: Boolean, default: false },        // a source refund created by the customer's "send back to original payment" request
    at:       { type: Date, default: Date.now },
  }],
  paymentMethod: { type: String, enum: ['razorpay', 'wallet', 'wallet+razorpay', 'demo'], default: 'razorpay' },
  // GST invoice issued in the STORE's name (see utils/expressInvoice.js)
  taxInvoice: { type: Schema.Types.Mixed, default: null },

  totalWeightKg: { type: Number, default: 0 },

  // Which delivery window the customer picked at checkout — same-day slots
  // (only future ones are offered) or a next-day slot. Optional/nullable so
  // existing orders placed before this field existed remain valid.
  deliverySlot: {
    date:  { type: String, default: null }, // 'YYYY-MM-DD'
    label: { type: String, default: null }, // e.g. '4:00 PM - 6:00 PM'
    isNextDay: { type: Boolean, default: false },
  },

  paymentStatus: { type: String, enum: ['pending', 'paid', 'failed'], default: 'pending' },
  orderStatus: {
    type: String,
    enum: ['placed', 'confirmed', 'preparing', 'packed', 'out_for_delivery', 'delivered', 'cancelled'],
    default: 'placed',
  },

  razorpayOrderId: String,
  razorpayPaymentId: String,
  razorpaySignature: String,
  isDemoOrder: { type: Boolean, default: false },

  confirmReminders: { type: Number, default: 0 },
  confirmReminderAt: { type: Date, default: null },
  cancelReason: String,
  notes: String,

  // Set when the order goes out for delivery (store's own rider or a partner) — shown to the customer.
  rider: { name: String, phone: String, assignedBy: String, assignedAt: Date },

  // Section 15 — delivery expense recorded by the Store Manager per order
  deliveryExpense: {
    partner: String,
    amount: { type: Number, default: null },
    recordedByName: String,
    recordedAt: Date,
  },

  // What the last daily settlement saw (see expressSettlementService); any difference is booked on the next statement.
  settled: { state: String, refunded: Number, goodwill: Number },

  timeline: [{
    status: String,
    note: String,
    at: { type: Date, default: Date.now },
  }],
}, { timestamps: true });

expressOrderSchema.index({ buyer: 1, createdAt: -1 });
expressOrderSchema.index({ store: 1, orderStatus: 1 });

module.exports = mongoose.model('ExpressOrder', expressOrderSchema);
