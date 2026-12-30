// Express sub-store DEFINITION (e.g. Proteins, Flowers, Fruits & Vegetables, Hampers & Gifts) — created and styled
// by the Super Admin, then assigned to individual Express stores via ExpressStore.subStores.assignments.
// It is only a grouping layer: products stay ordinary ExpressProducts; ExpressStoreProduct.subStore says which
// sub-store a product sits in at a given store (null = the store's main shop, exactly as before).
const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  name:        { type: String, required: true, trim: true, maxlength: 60 },
  slug:        { type: String, required: true, trim: true, lowercase: true, unique: true },
  description: { type: String, default: '', trim: true, maxlength: 200 },
  banner:      { type: String, default: '' },     // wide banner image
  thumbnail:   { type: String, default: '' },     // square card / icon image
  accent:      { type: String, default: '#16a34a' },   // card accent colour
  emoji:       { type: String, default: '' },
  sortOrder:   { type: Number, default: 0 },      // default order (a store can override per assignment)
  offReason:   { type: String, default: null },
  isActive:    { type: Boolean, default: true },  // legacy all-stores switch: handed to the stores at startup, never set any more
  askGiftMessage: { type: Boolean, default: false },  // checkout shows a "gift message / card note" box for orders from this sub-store
  separateCheckout: { type: Boolean, default: false }, // true = items from this sub-store are paid/delivered as their OWN order (default for every store; a store can override)
  // Starting delivery rule copied to a store when this sub-store is assigned to it; after that the store sets its own.
  // same_day = normal same-day / slot delivery · prebook = future date only (same-day OFF) · both = customer chooses.
  deliveryMode:   { type: String, enum: ['same_day', 'prebook', 'both'], default: 'same_day' },
  prebookMinDays: { type: Number, default: 1, min: 1, max: 14 },   // earliest delivery: N days after the order day (2 = order today → earliest slot is 2 days later)
  prebookMaxDays: { type: Number, default: 3, min: 1, max: 30 },   // furthest delivery date
  createdBy:   { type: String, default: '' },
}, { timestamps: true });

module.exports = mongoose.models.ExpressSubStore || mongoose.model('ExpressSubStore', schema);
