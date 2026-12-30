// ============================================
// EPTOMART EXPRESS — Product Model
// Two kinds of product live in this one collection:
//   1. Koyambedu-linked — koyambeduProduct is set; name/description/images/
//      category always come from the linked KoyambeduProduct, live, via
//      populate. Never denormalized/copied onto this document.
//   2. Native — koyambeduProduct is absent. Everything (name, description,
//      image, category, optional combo contents) lives directly on this
//      document instead. Created by the Express admin from inside Express
//      (Admin -> Create Product/Combo), and NEVER touches Koyambedu Daily's
//      catalog, product-create endpoints, or collection in any way — these
//      products/combos exist only within Express.
// Either way, everything Express actually owns and manages independently
// is here: procurement cost, unit-of-sale for logistics costing, and
// margin overrides. Per-store availability/stock is separate again, in
// ExpressStoreProduct.
// ============================================
const mongoose = require('mongoose');
const { Schema } = mongoose;

const expressProductSchema = new mongoose.Schema({
  // The Koyambedu Daily product this Express listing displays as, when
  // linked (see header comment). Optional — absent entirely for native
  // Express-only products, never explicitly null (see the unique index
  // below, which is sparse: a sparse index only skips documents where the
  // field is truly ABSENT, not ones storing an explicit null — the exact
  // bug fixed for `plu` elsewhere in this file, so the same rule applies
  // here: omit the key for native products, never set it to null).
  koyambeduProduct: { type: mongoose.Schema.Types.ObjectId, ref: 'KoyambeduProduct' },

  // ── Native-product fields (Express's own, Koyambedu-independent) ──────
  // Only populated when koyambeduProduct is absent. Kept separate rather
  // than reusing Koyambedu's schema/collection so Express's self-service
  // product/combo creation never has any write (or even indirect) access
  // to Koyambedu Daily's catalog.
  name:        { type: String, trim: true, default: null },
  description: { type: String, default: '' },
  image:       { type: String, default: null },
  // Free-text, Express-only grouping — intentionally not a ref to
  // KoyambeduCategory, which would reintroduce a Koyambedu dependency.
  category:    { type: String, trim: true, default: null },
  nameOverride: { type: String, trim: true, default: null },  // Koyambedu-linked items only: Express display name set by admin (Koyambedu name stays untouched)
  nameTamil:    { type: String, trim: true, default: '' },   // optional — Tamil script name (shown in search)
  nameTanglish: { type: String, trim: true, default: '' },   // optional — Tamil written in English letters, e.g. "thakkali"

  // A combo bundles several OTHER ExpressProducts (native or Koyambedu-
  // linked, either is fine) under one purchasable item. comboContents is
  // informational/display-only — shown to the customer and to procurement/
  // stock planning; it does not affect pricing (the combo has its own
  // price via ExpressOnlineListing, same as any other product) or deduct
  // stock from the component products automatically.
  isCombo: { type: Boolean, default: false },
  comboContents: {
    type: [{
      product: { type: Schema.Types.ObjectId, ref: 'ExpressProduct' },
      name:    { type: String, required: true }, // snapshot at selection time
      unit:    { type: String, required: true },
      qty:     { type: Number, required: true, min: 0 },
    }],
    default: [],
  },

  // How Express prices/sells this product — independent of however
  // Koyambedu Daily prices the same underlying product.
  unit: {
    type: String,
    enum: require('../utils/expressUnits').UNITS,
    required: true,
  },
  isWeightBased: { type: Boolean, default: true },
  // Only relevant when unit === 'bunch' (or any non-weight unit that still
  // needs a weight-equivalent for logistics-cost distribution).
  // e.g. 10 bunches of coriander = 1 kg  ->  unitsPerKg = 10
  unitsPerKg: { type: Number, default: null },
  // Smallest quantity a customer can order/add in one step — admin-set per
  // product (e.g. radish can only be ordered starting from 0.25 kg). The
  // customer-facing stepper (ExpressShop.jsx) starts the "Add" action at
  // this quantity and increments/decrements by it from then on, replacing
  // what used to be one hardcoded 250g/500g/1kg set for every kg product.
  // Only meaningful for isWeightBased (kg/gram/litre-style) products —
  // piece/dozen/bunch-style items always step by whole units regardless of
  // this value. Default 0.25 preserves the previous global behaviour
  // (250 g minimum) for every product saved before this field existed.
  minOrderQty: { type: Number, default: 0.25, min: 0.01 },
  // Merchant-set cap on how much of this product one customer can carry in
  // a single order — a business rule (e.g. "max 2 kg of onions per order"),
  // entirely distinct from stockQty (physical availability at a store).
  // Null = no cap, so an unconfigured product behaves exactly as before
  // (only the stock level limits quantity). Enforced in addToCart/
  // updateCartItem alongside, not instead of, the existing stock check.
  maxOrderQty: { type: Number, default: null, min: 0.01 },
  // Admin-entered procurement cost, per kg (or per unit for non-weight items
  // that don't have a unitsPerKg conversion, e.g. price per piece)
  procurementBaseCost: { type: Number, required: true, min: 0 },
  // Optional product-specific margin override (section 3) — replaces the
  // default platform-charge percentage from ExpressMarginConfig for this
  // product only. Null = use the global default.
  customMarginPct: { type: Number, default: null, min: 0, max: 500 },
  isActive: { type: Boolean, default: true },
  // Optional per-product GST; null = use the store's default rate.
  gstRate: { type: Number, default: null, min: 0, max: 28 },
  hsnCode: { type: String, trim: true, default: null },
  hsnAuto: { type: Boolean, default: false },   // true = assigned automatically from the name; owner should verify
  // Set only for products a STORE OWNER created for their own store. Such a
  // product is invisible in every other store's catalogue. Absent/null =
  // company-wide (admin-created / Koyambedu-linked) as before.
  ownerStore: { type: mongoose.Schema.Types.ObjectId, ref: 'ExpressStore', default: null },

  // Quick-entry code for the POS terminal — a 3-digit PLU-style code so the
  // POS operator can type a number instead of searching by name. Auto-
  // assigned when the product is linked into Express, based on the linked
  // KoyambeduProduct's category: 100-199 for Vegetables, 200-299 for
  // Fruits. Products in any other category (or where the category can't be
  // confidently matched) get no code and can have one assigned manually
  // by admin later (see adminSetProductPlu). Null = no code assigned.
  // No `default: null` here on purpose — the unique index below is sparse,
  // which only skips documents where the field is entirely ABSENT, not
  // documents that explicitly store `plu: null`. Giving this a default of
  // null would mean every product with no detected PLU series ends up with
  // the field present-and-null, and the second such product collides with
  // the first on the unique index (E11000 duplicate key: { plu: null }).
  // Always omit the key (or use $unset) rather than assigning null — see
  // resolveExpressProduct/createProduct/adminSetProductPlu.
  plu: { type: Number, min: 100, max: 299 },
  // Imported from the old standalone Fruit Baskets & Hampers vertical (lets the import be re-run without duplicates)
  legacyFruitBasket: { type: mongoose.Schema.Types.ObjectId, ref: 'FruitBasketProduct', default: undefined },
}, { timestamps: true });

// Keep the HSN that was entered; otherwise suggest one and flag it. Unclear products stay blank until somebody fills them in.
// (Koyambedu-linked products have no name here — expressHsnService fills those in from the linked product.)
expressProductSchema.pre('validate', function (next) {
  const { guessHsn, valid } = require('../utils/expressHsn');
  if (!valid(this.hsnCode)) { this.hsnCode = guessHsn(this.nameOverride || this.name, this.category); this.hsnAuto = !!this.hsnCode; }
  else if (this.isModified('hsnCode') && !(this.isNew && this.hsnAuto)) this.hsnAuto = false;   // a new copy of a product keeps the "guessed" flag
  next();
});
expressProductSchema.index({ isActive: 1 });
expressProductSchema.index({ plu: 1 }, { unique: true, sparse: true });
// Sparse, not inline `unique: true` — koyambeduProduct is now optional
// (native products omit it entirely), so this must only enforce uniqueness
// among documents that actually have the field set.
expressProductSchema.index({ koyambeduProduct: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model('ExpressProduct', expressProductSchema);
