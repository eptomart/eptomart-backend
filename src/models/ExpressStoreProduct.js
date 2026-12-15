// ============================================
// EPTOMART EXPRESS — Store Product (per-store availability + stock) Model
// Links a master ExpressProduct to one ExpressStore with its own ON/OFF
// toggle and stock balance. One document per (store, product) pair.
// ============================================
const mongoose = require('mongoose');

const expressStoreProductSchema = new mongoose.Schema({
  store: { type: mongoose.Schema.Types.ObjectId, ref: 'ExpressStore', required: true },
  product: { type: mongoose.Schema.Types.ObjectId, ref: 'ExpressProduct', required: true },
  // Sub-store this product sits in at THIS store (ExpressSubStore). null = the main shop, as before.
  subStore: { type: mongoose.Schema.Types.ObjectId, ref: 'ExpressSubStore', default: null, index: true },
  // Only used by always-in-stock stores: the owner/admin has stocked this item out (stays out until turned back on)
  manualOut: { type: Boolean, default: false },
  // Koyambedu Express store only: the Koyambedu Daily price the owner last reviewed this item against (price-review notifications)
  reviewedDailyPrice: { type: Number, default: null },
  // Store Manager's ON/OFF toggle for this product at their store (section 11)
  isAvailable: { type: Boolean, default: true },
  // Super-admin approval before an item goes LIVE ONLINE. Rows created before
  // this feature (or by admin) have no status = approved. An owner adding an
  // item creates it as 'pending'; customers cannot see or buy a pending or
  // rejected item online (counter/POS selling is unaffected).
  approval: {
    status:      { type: String, enum: ['approved', 'pending', 'rejected'], default: undefined },
    requestedAt: { type: Date, default: null },
    decidedAt:   { type: Date, default: null },
    decidedBy:   { type: String, default: null },
    note:        { type: String, default: null },
  },
  // Current stock balance at this store, in the product's base unit
  stockQty: { type: Number, default: 0, min: 0 },
  // Optional per-store selling price override, in ₹ per base unit. When
  // set, this replaces the globally-computed margin price (see
  // expressPricingService.computeSellingPrice) for THIS store only —
  // other stores selling the same ExpressProduct keep using the global
  // margin calculation unless they also have their own override. Null
  // means "use the global computed price", which is the default and
  // preserves all existing pricing behavior.
  priceOverride: { type: Number, default: null, min: 0 },
  // Store owner's own POS code for this product at THIS store. Replaces the system-generated
  // ExpressProduct.plu here only (see effectivePlu). Omitted (never null) when not set.
  pluOverride: { type: Number, min: 1, max: 9999 },
  // Owner-set order limits for THIS store (null/absent = use the product's own minOrderQty / maxOrderQty).
  minQtyOverride: { type: Number, min: 0.01, default: null },
  maxQtyOverride: { type: Number, min: 0.01, default: null },
  // Owner pricing workbench (all optional; selling prices themselves stay priceOverride (counter) and the
  // online listing price). Cost is the store's own buying price; for A88-linked stores the live A88
  // landing cost is used instead. Margin is remembered only so the editor reopens as the owner left it.
  costPrice:   { type: Number, min: 0 },
  marginMode:  { type: String, enum: ['percent', 'rupees'] },
  marginValue: { type: Number, min: 0 },
  // A88-linked stores: after every sale the shelf is topped back up to this quantity from A88 (0/unset = off)
  autoRefillTo: { type: Number, min: 0 },
  // Audit trail for the last ON/OFF flip (section 11 requires who/when)
  lastToggle: {
    isAvailable: { type: Boolean, default: null },
    byName: { type: String, default: null },
    at: { type: Date, default: null },
  },
}, { timestamps: true });

expressStoreProductSchema.index({ store: 1, product: 1 }, { unique: true });
expressStoreProductSchema.index({ store: 1, isAvailable: 1 });
// One owner-set code per store (partial: only documents that actually have an override)
expressStoreProductSchema.index({ store: 1, pluOverride: 1 }, { unique: true, partialFilterExpression: { pluOverride: { $type: 'number' } } });

/** The code POS staff type: the owner's override if set, else the system-generated one. */
expressStoreProductSchema.statics.effectiveMin = (sp, prod) => sp?.minQtyOverride ?? prod?.minOrderQty ?? null;
expressStoreProductSchema.statics.effectiveMax = (sp, prod) => sp?.maxQtyOverride ?? prod?.maxOrderQty ?? null;
expressStoreProductSchema.statics.effectivePlu = (sp) => (sp?.pluOverride ?? sp?.product?.plu ?? null);

module.exports = mongoose.model('ExpressStoreProduct', expressStoreProductSchema);
