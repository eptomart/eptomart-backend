// ============================================
// KOYAMBEDU ORDER MODEL — v2
// Supports full audit trail, partial declines,
// 3-stage invoicing, and centralized pricing.
// ============================================
const mongoose = require('mongoose');
const { Schema } = mongoose;

// ── Per-item schema ───────────────────────────
const orderItemSchema = new Schema({
  product:       { type: Schema.Types.ObjectId, ref: 'KoyambeduProduct' },
  seller:        { type: Schema.Types.ObjectId, ref: 'KoyambeduSeller' },
  name:          String,
  unit:          String,
  unitLabel:     String,
  // Grade (null for non-graded products)
  gradeKey:      { type: String, enum: ['premium','mixed','economy'], default: null },
  gradeName:     { type: String, default: null },

  // Quantities — orderedQty never changes after save
  orderedQty:    { type: Number, default: 0 },   // original qty at order time
  confirmedQty:  { type: Number, default: 0 },   // qty SA confirmed (starts = orderedQty)
  declinedQty:   { type: Number, default: 0 },   // orderedQty - confirmedQty

  // Alias kept for backward-compat reads
  quantity:      { type: Number, default: 0 },   // mirrors confirmedQty after SA review; orderedQty before

  deliveryType:  { type: String, enum: ['today','tomorrow'], default: 'tomorrow' },
  orderedPrice:  Number,   // unit price at order time (never changes)
  finalPrice:    Number,   // after any revision
  priceRevised:  { type: Boolean, default: false },
  sellerPayout:  { type: Number, default: 0 },

  // Item-level lifecycle
  itemStatus: {
    type: String,
    enum: ['pending', 'confirmed', 'declined', 'partial'],
    default: 'pending',
  },
  declinedReason: { type: String, default: 'unavailable' },

  // SA who actioned this item
  actionedBy:    { type: Schema.Types.ObjectId, ref: 'KoyambeduSellerAdmin' },
  actionedAt:    Date,

  // Set only on item rows appended via the "Add More Items" order-amendment
  // feature (see `amendments` below) — never on rows from the original
  // placeOrder. Purely informational (lets the UI badge these rows as
  // "Added on <date>"); doesn't change how pricing/SA-review treats them.
  isAmendment:   { type: Boolean, default: false },
  amendedAt:     Date,

  // Bill-specific procurement (supplier purchase) cost per unit for THIS
  // order's line — lets admin enter procurement cost bill by bill in the
  // P&L tab instead of only one shared value applied to every order for the
  // product that day (see KoyambeduProcurementChecklist.purchaseCostPerUnit,
  // which remains the day-level default when this is left unset).
  procurementCostPerUnit: { type: Number, default: null },
}, { _id: true });

// ── Immutable original-order snapshot ─────────
const itemsOrderedSchema = new Schema({
  product:      { type: Schema.Types.ObjectId, ref: 'KoyambeduProduct' },
  seller:       { type: Schema.Types.ObjectId, ref: 'KoyambeduSeller' },
  name:         String,
  unit:         String,
  orderedQty:   Number,
  unitPrice:    Number,
  lineTotal:    Number,
  sellerPayout: Number,
  // Grade snapshot
  gradeKey:     { type: String, enum: ['premium','mixed','economy'], default: null },
  gradeName:    { type: String, default: null },
  isAmendment:  { type: Boolean, default: false }, // see orderItemSchema.isAmendment above
}, { _id: true });

// ── Order-amendment record ("Add More Items") ─────────────────
// One entry per successful top-up payment. Never edited after creation
// except to flip status pending_payment → paid/failed — the `items`
// snapshot inside is what actually got appended to `items`/`itemsOrdered`
// above, kept here as a standalone audit trail of what was added and when.
const amendmentItemSchema = new Schema({
  product:      { type: Schema.Types.ObjectId, ref: 'KoyambeduProduct' },
  seller:       { type: Schema.Types.ObjectId, ref: 'KoyambeduSeller' },
  name:         String,
  unit:         String,
  gradeKey:     { type: String, enum: ['premium','mixed','economy'], default: null },
  gradeName:    { type: String, default: null },
  addedQty:     Number, // qty added in THIS amendment (delta for an existing item, full qty for a new one)
  unitPrice:    Number,
  lineTotal:    Number,
  sellerPayout: Number,
  isNewItem:    Boolean, // true = product wasn't on the order before; false = increased an existing item
}, { _id: false });

const amendmentSchema = new Schema({
  items:             [amendmentItemSchema],
  itemsAmount:       { type: Number, default: 0 }, // sum of item lineTotals only (no fees)
  // Extra delivery/platform/packing charge, if adding these items pushed the
  // order's combined weight out of the small-order discount tier it was on
  // (see priceAmendmentRequest). 0 when no tier change happens.
  feeSurcharge:      { type: Number, default: 0 },
  amount:            { type: Number, default: 0 }, // TOTAL charged = itemsAmount + feeSurcharge
  // Snapshot of the recomputed delivery/platform/packing charges to apply
  // to order.pricing once this amendment is paid — only set when
  // feeSurcharge > 0 (order dropped out of small-order pricing).
  newCharges:        { type: Schema.Types.Mixed, default: undefined },
  status:            { type: String, enum: ['pending_payment', 'paid', 'failed'], default: 'pending_payment' },
  razorpayOrderId:   String,
  razorpayPaymentId: String,
  razorpaySignature: String,
  createdAt:         { type: Date, default: Date.now },
  paidAt:            Date,
}, { _id: true });

// ── Delivery-address change record ─────────────────────────────
// One entry per customer address change after the order was placed. If the
// new location raises the delivery/platform/packing charge, the difference
// is collected via a separate Razorpay payment (status flips to 'paid' in
// verifyAddressChange); if it lowers it, the difference is credited to the
// customer's Koyambedu wallet and the entry is created already 'applied'.
const addressChangeSchema = new Schema({
  fromAddress:   Schema.Types.Mixed,
  toAddress:     Schema.Types.Mixed,
  toLocation:    Schema.Types.Mixed,
  oldDistanceKm: Number,
  newDistanceKm: Number,
  oldCharges:    Number,   // delivery + platform + packing before
  newCharges:    Number,   // ... after
  delta:         Number,   // + customer pays, - credited to wallet
  newChargeBreakdown: { type: Schema.Types.Mixed, default: undefined },
  hubName:       String,
  status:        { type: String, enum: ['pending_payment', 'paid', 'applied', 'failed'], default: 'pending_payment' },
  razorpayOrderId:   String,
  razorpayPaymentId: String,
  createdAt:     { type: Date, default: Date.now },
  appliedAt:     Date,
}, { _id: true });

// ── Timeline event ─────────────────────────────
const timelineSchema = new Schema({
  event:       { type: String, required: true }, // e.g. 'order_placed', 'item_declined'
  description: String,
  actor: {
    role:   String,   // 'customer' | 'seller_admin' | 'super_admin' | 'system'
    userId: { type: Schema.Types.ObjectId, ref: 'User' },
    name:   String,
  },
  meta:      { type: Schema.Types.Mixed },
  timestamp: { type: Date, default: Date.now },
}, { _id: false });

// ── Audit log entry ────────────────────────────
const auditLogSchema = new Schema({
  action:        String,  // 'item_declined' | 'qty_reduced' | 'refund_initiated' | 'order_cancelled' etc.
  actorRole:     String,
  actorId:       { type: Schema.Types.ObjectId, ref: 'User' },
  timestamp:     { type: Date, default: Date.now },
  previousValue: Schema.Types.Mixed,
  newValue:      Schema.Types.Mixed,
  amount:        Number,
  refundMethod:  String,  // 'wallet' | 'razorpay' | null
  notes:         String,
}, { _id: false });

// ── Main schema ────────────────────────────────
const koyambeduOrderSchema = new Schema({
  orderId: { type: String, unique: true },

  // Buyer — PRIVATE, never exposed to seller
  buyer:        { type: Schema.Types.ObjectId, ref: 'User', required: true },
  buyerLocation: {
    lat:        Number,
    lng:        Number,
    areaName:   String,
    city:       String,
    pincode:    String,
    distanceKm: Number,
  },
  shippingAddress: {
    fullName:     String,
    phone:        String,   // PRIVATE
    addressLine1: String,   // PRIVATE
    addressLine2: String,
    city:         { type: String, default: 'Chennai' },
    pincode:      String,
    landmark:     String,
  },

  // ── ORIGINAL ORDER SNAPSHOT (immutable after placeOrder) ──
  itemsOrdered: [itemsOrderedSchema],

  // ── WORKING ITEMS (SA can confirm/decline/reduce) ──
  items: [orderItemSchema],

  // Delivery
  deliveryType:        { type: String, enum: ['today','tomorrow','mixed'], default: 'tomorrow' },
  deliveryDate:        Date,
  deliverySlot:        { type: String, default: '9 AM – 12 PM' },
  deliverySlotKey:     { type: String, enum: ['slot1','slot2','slot3','slot4'], default: 'slot2' },
  deliveryPartner:     String,
  deliveryPersonPhone: String,  // PRIVATE — admin only

  // Procurement cycle
  orderTimestamp:  { type: Date, default: Date.now },
  procurementDate: Date,
  cutoffCycle:     String,

  // ── ORDER STATUS ───────────────────────────────
  orderStatus: {
    type: String,
    enum: [
      'payment_pending',         // razorpay order created, awaiting payment confirmation
      'placed',                  // payment received / COD placed
      'pending_confirmation',    // waiting for SA review
      'sa_review_submitted',     // SA submitted changes, waiting Super Admin approval
      'price_revision_pending',  // legacy: seller requested price change
      'confirmed',               // Super Admin approved, order confirmed
      'packing',
      'dispatched',
      'delivered',
      'reported',                // customer reported a delivery issue (awaiting resolution)
      'cancelled',
      'closed',                  // manually closed by Super Admin (with comments)
      'refund_initiated',
    ],
    default: 'placed',
  },

  // ── SA REVIEW FLOW ────────────────────────────
  saReview: {
    status: {
      type: String,
      enum: ['pending', 'in_progress', 'submitted', 'approved', 'rejected'],
      default: 'pending',
    },
    reviewedBy:   { type: Schema.Types.ObjectId, ref: 'KoyambeduSellerAdmin' },
    reviewedAt:   Date,
    submittedAt:  Date,
    notes:        String,
    // Calculated refund amount at time of SA submission
    pendingRefundAmount: { type: Number, default: 0 },
    refundMethod:        { type: String, enum: ['wallet','razorpay','cod_deduction','none'], default: 'none' },
  },

  // ── SUPER ADMIN APPROVAL ──────────────────────
  adminApproval: {
    status: {
      type: String,
      enum: ['pending', 'approved', 'rejected'],
      default: 'pending',
    },
    approvedBy:  { type: Schema.Types.ObjectId, ref: 'User' },
    approvedAt:  Date,
    notes:       String,
  },

  // ── INVOICE METADATA ──────────────────────────
  invoices: {
    proforma: {
      number:      String,
      generatedAt: Date,
      isAvailable: { type: Boolean, default: false },
    },
    confirmation: {
      number:      String,
      generatedAt: Date,
      isAvailable: { type: Boolean, default: false },
    },
    tax: {
      number:      String,
      generatedAt: Date,
      isAvailable: { type: Boolean, default: false },
    },
  },

  // ── LEGACY PRICE REVISION (kept for old orders) ──
  priceRevision: {
    requested:    { type: Boolean, default: false },
    requestedAt:  Date,
    requestedBy:  { type: Schema.Types.ObjectId, ref: 'KoyambeduSeller' },
    revisedItems: [{
      productId:     Schema.Types.ObjectId,
      name:          String,
      originalPrice: Number,
      revisedPrice:  Number,
    }],
    revisedTotal:  Number,
    buyerResponse: { type: String, enum: ['pending','approved','rejected'], default: 'pending' },
    respondedAt:   Date,
  },

  // Payment
  paymentMethod: { type: String, enum: ['razorpay','cod','upi','wallet_full','a88_credit'], default: 'razorpay' },
  paymentStatus: { type: String, enum: ['pending','paid','refunded','failed'], default: 'pending' },
  // Set for the fixed demo/review account (User.isDemoAccount) — see
  // createRazorpayOrder/verifyPayment below. Excluded from revenue reports.
  isDemoOrder: { type: Boolean, default: false },
  paymentDetails: {
    razorpayOrderId:   String,
    razorpayPaymentId: String,
    razorpaySignature: String,
    upiRef:            String,
    paidAt:            Date,
  },

  // "Add More Items" — customer top-up payments made on this order after
  // the original placeOrder/verifyPayment, up until the same-day cutoff.
  // Purely additive: see amendmentSchema above.
  amendments: [amendmentSchema],
  addressChanges: [addressChangeSchema],

  // ── PRICING — single source of truth ──────────
  // pricing: original values set at order time (never mutated)
  pricing: {
    subtotal:            { type: Number, default: 0 },
    deliveryCharge:      { type: Number, default: 249 },
    deliveryDistance:    { type: Number, default: 0 },
    deliveryHub:         { type: String, default: '' },  // hub the distance was measured from
    platformFee:         { type: Number, default: 15 },
    packingLogisticsFee: { type: Number, default: 0 },
    serviceFee:          { type: Number, default: 0 },  // legacy
    discount:            { type: Number, default: 0 },   // coupon + business discount
    businessDiscount:    { type: Number, default: 0 },   // the registered-business part of `discount` (info only)
    couponCode:          String,
    walletAdjustment:    { type: Number, default: 0 }, // wallet credits applied at checkout (positive = saves, negative = debt)
    total:               { type: Number, default: 0 },
    revisedTotal:        Number,
    refundAmount:        Number,
    // Small-order discount display (see computeKoyambeduCharges) — only set
    // when isSmallOrder is true. Original (pre-discount) delivery/platform
    // fee, shown struck-through next to the discounted amount so the
    // customer sees it as a promotion, not just a lower price.
    isSmallOrder:           { type: Boolean, default: false },
    originalDeliveryCharge: Number,
    originalPlatformFee:    Number,
    // Super-admin fee waiver applied to this order (percent off delivery / platform fee)
    feeDiscount: { deliveryPercent: Number, platformPercent: Number },
    offersApplied: [String], // customer-selected offers: 'delivery' | 'platform'
  },

  // calculatedPricing: always recomputed by orderCalculationService, stored for synchronization
  calculatedPricing: {
    originalOrderValue:   { type: Number, default: 0 }, // sum(orderedQty * unitPrice)
    declinedRefundAmount: { type: Number, default: 0 }, // sum(declinedQty * unitPrice)
    confirmedItemsTotal:  { type: Number, default: 0 }, // sum(confirmedQty * unitPrice) for non-declined
    platformFee:          { type: Number, default: 15 },
    packingLogisticsFee:  { type: Number, default: 0 },
    deliveryCharge:       { type: Number, default: 0 },
    gst:                  { type: Number, default: 0 }, // 0% for fresh produce
    walletAdjustment:     { type: Number, default: 0 }, // wallet credits applied
    couponDiscount:       { type: Number, default: 0 },
    finalPayableAmount:   { type: Number, default: 0 }, // confirmedItemsTotal + fees - adjustments
    lastCalculatedAt:     Date,
  },

  // Refund (full order)
  refund: {
    status:      { type: String, enum: ['not_applicable','initiated','completed','failed','manual_required'] },
    amount:      Number,
    reason:      String,
    initiatedAt: Date,
  },

  // Partial refunds (Razorpay)
  partialRefunds: [{
    amount:           { type: Number, required: true },
    reason:           String,
    razorpayRefundId: String,
    status:           { type: String, enum: ['initiated','completed','failed'], default: 'initiated' },
    initiatedAt:      { type: Date, default: Date.now },
    initiatedBy:      { type: Schema.Types.ObjectId, ref: 'User' },
  }],

  // Admin notes
  adminNotes:   String,
  cancelReason: String,
  closeComments: String,   // Super Admin's comments when manually closing

  // Who fulfilled this order (free text, e.g. staff/packer name) — set from
  // the admin Fulfillment tab. Purely informational/reporting, does not
  // affect order status or any business logic.
  fulfilledBy:          { type: String, default: '' },
  fulfilledByUpdatedAt: Date,
  fulfilledByUpdatedBy: { type: Schema.Types.ObjectId, ref: 'User' },

  // ── CUSTOMER DELIVERY ACKNOWLEDGEMENT ─────────
  // After delivery the customer confirms what actually arrived.
  deliveryAck: {
    status: {
      type: String,
      enum: ['none', 'all_received', 'partial_issue', 'not_received'],
      default: 'none',
    },
    submittedAt: Date,
    // For partial/damaged: per-item missing quantities reported by customer
    issues: [{
      name:       String,
      unit:       String,
      missingQty: Number,
      note:       String,
    }],
    // Customer accepted the Super Admin's resolution → order closed
    resolutionAccepted:   { type: Boolean, default: false },
    resolutionAcceptedAt: Date,
    // Raised for partial_issue / not_received — surfaces on SA & admin dashboards
    alert: {
      active:      { type: Boolean, default: false },
      type:        { type: String, enum: ['partial_issue', 'not_received'] },
      raisedAt:    Date,
      resolvedAt:  Date,
      resolvedBy:  { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      resolution:  String,
    },
  },

  // ── PROCUREMENT PRICING (generated after actual procurement) ──────────────
  // Immutable once procurementPricing.status === 'confirmed'.
  procurementPricing: {
    status: {
      type: String,
      enum: ['not_generated', 'generated', 'confirmed'],
      default: 'not_generated',
    },
    generatedAt:  Date,
    generatedBy:  { type: Schema.Types.ObjectId, ref: 'User' },
    confirmedAt:  Date,
    confirmedBy:  { type: Schema.Types.ObjectId, ref: 'User' },
    // Per-item breakdown (generated from confirmed items)
    items: [{
      productId:         { type: Schema.Types.ObjectId, ref: 'KoyambeduProduct' },
      name:              String,
      unit:              String,
      confirmedQty:      Number,
      estimatedUnitPrice:Number,  // orderedPrice at order time
      actualUnitPrice:   Number,  // entered by admin after procurement
      lineEstimated:     Number,  // estimatedUnitPrice × confirmedQty
      lineActual:        Number,  // actualUnitPrice × confirmedQty
      lineDiff:          Number,  // lineEstimated - lineActual (+ve = credit, -ve = due)
      walletAction:      { type: String, enum: ['credit', 'due', 'none'], default: 'none' },
      walletAmount:      { type: Number, default: 0 },
    }],
    totalEstimated:    { type: Number, default: 0 },
    totalActual:       { type: Number, default: 0 },
    totalWalletCredit: { type: Number, default: 0 }, // sum of credits
    totalWalletDue:    { type: Number, default: 0 }, // sum of dues (always positive)
    netWalletAdjustment: { type: Number, default: 0 }, // totalWalletCredit - totalWalletDue (+ve = net credit)
    // Set to true once wallet transactions are created — prevents double-processing
    walletAdjustmentApplied:   { type: Boolean, default: false },
    walletAdjustmentAppliedAt: Date,
  },

  // Internal cost tracking (admin only — never shown to customer)
  adminCosts: {
    actualDeliveryCost: { type: Number, default: 0 },
    miscExpenses:       { type: Number, default: 0 },
    // Added for the Inventory / Purchase / Profit dashboard — per-order
    // transportation & packing charges, used to compute customer-wise profit.
    // Purely additive fields; existing two fields above are untouched.
    transportCharge:    { type: Number, default: 0 },
    packingCharge:       { type: Number, default: 0 },
    // Who paid this bill's transport / packing out of pocket (for settlement)
    costPaidBy:         { type: String, default: '' },
    // Added for the daily P&L report (see adminPnLDay in koyambeduController) —
    // outflow-side platform/aggregator fee and the Razorpay gateway deduction
    // for this order. Distinct from pricing.platformFee, which is what the
    // CUSTOMER was charged — these are what Eptomart actually paid out.
    platformFeeCost:    { type: Number, default: 0 },
    razorpayDeduction:  { type: Number, default: 0 },
    costNote:           String,
    updatedAt:          Date,
    updatedBy:          { type: Schema.Types.ObjectId, ref: 'User' },
  },

  // ── DAILY PRICE REVISION (automatic market-price sync) ──────────────────
  // Each time an admin action triggers the price revision service, it checks
  // if today's product prices differ from the last known finalPrice on each item.
  // If prices changed, wallet adjustments are created and item.finalPrice is updated.
  // Idempotency: lastRevisionHash is a SHA-256 of the current prices. If it
  // matches what was last applied, the service skips processing (prices unchanged).
  // priceLocked = true once the Procurement/Tax invoice is generated — no further revisions.
  dailyPriceRevision: {
    lastRevisionHash:   { type: String, default: null },   // SHA-256 of price snapshot
    lastAppliedAt:      { type: Date },
    totalCreditApplied: { type: Number, default: 0 },      // cumulative wallet credits
    totalDebitApplied:  { type: Number, default: 0 },      // cumulative wallet debits
    priceLocked:        { type: Boolean, default: false },  // true after procurement invoice
    lockedAt:           { type: Date },
    revisions: [{
      appliedAt:      { type: Date, default: Date.now },
      triggeredBy:    String,   // 'confirm_item' | 'decline_item' | 'reduce_qty' | 'status_update' | 'manual' etc.
      items: [{
        productId:           { type: mongoose.Schema.Types.ObjectId, ref: 'KoyambeduProduct' },
        name:                String,
        gradeKey:            String,
        qty:                 Number,
        previousFinalPrice:  Number,
        newFinalPrice:       Number,
        diff:                Number,   // previousFinalPrice - newFinalPrice (+ve = price dropped)
        walletAction:        { type: String, enum: ['credit', 'debit', 'none'] },
        walletAmount:        Number,
      }],
      totalCredit:      { type: Number, default: 0 },
      totalDebit:       { type: Number, default: 0 },
      netWalletChange:  Number,   // totalCredit - totalDebit (+ve = net credit to customer)
    }],
  },

  // ── PACKING PROGRESS (thermal-printer admin tab) ──────────────
  // Tracks which item names have already been printed as a "pack label" so
  // the admin doesn't have to manually re-select/deselect the same items
  // every time they print the next pack for this order. Cleared only via
  // an explicit reset (with a reason, for audit purposes) if a pack needs
  // to be redone. Purely additive — not read or written by any existing
  // order logic, checkout, pricing, or business rule.
  packingProgress: {
    printedItemNames: { type: [String], default: [] },
    resets: [{
      reason:   String,
      resetBy:  { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      resetAt:  { type: Date, default: Date.now },
    }],
  },

  // ── TIMELINE & AUDIT ─────────────────────────
  timeline: [timelineSchema],
  auditLog:  [auditLogSchema],

  // Timestamps
  placedAt:    { type: Date, default: Date.now },
  confirmedAt: Date,
  dispatchedAt:Date,
  deliveredAt: Date,

}, { timestamps: true });

// Auto-generate orderId
koyambeduOrderSchema.pre('save', function(next) {
  if (!this.orderId) {
    const ts   = Date.now().toString(36).toUpperCase();
    const rand = Math.random().toString(36).substring(2, 5).toUpperCase();
    this.orderId = `KBD${ts}${rand}`;
  }
  next();
});

koyambeduOrderSchema.index({ buyer: 1, createdAt: -1 });
koyambeduOrderSchema.index({ orderId: 1 });
koyambeduOrderSchema.index({ orderStatus: 1 });
koyambeduOrderSchema.index({ 'items.seller': 1 });
koyambeduOrderSchema.index({ paymentStatus: 1 });
koyambeduOrderSchema.index({ 'saReview.status': 1 });
koyambeduOrderSchema.index({ 'adminApproval.status': 1 });

// A88 super-store orders: a cancellation puts the stock back on the A88 shelf.
koyambeduOrderSchema.post('save', function (doc) {
  if (doc.paymentMethod === 'a88_credit' && doc.orderStatus === 'cancelled') {
    require('../services/a88Service').reverseForOrder(doc._id).catch(e => console.error('[a88] restock failed', doc.orderId, e.message));
  }
});

module.exports = mongoose.model('KoyambeduOrder', koyambeduOrderSchema);
