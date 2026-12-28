// ============================================
// WHOLESALE MARKET (tenant) — one per city/market (e.g. Chennai – Koyambedu).
// Every Koyambedu-Daily record belongs to a market (see utils/marketContext + models/plugins/marketScope).
// The first market is the "default" one and owns all data created before markets existed.
// ============================================
const mongoose = require('mongoose');
const { Schema } = mongoose;

const marketSchema = new Schema({
  name:      { type: String, required: true, trim: true },              // "Chennai – Koyambedu"
  slug:      { type: String, required: true, unique: true, lowercase: true, trim: true },
  city:      { type: String, required: true, trim: true },
  state:     { type: String, trim: true, default: '' },
  brandName: { type: String, trim: true, default: '' },                 // shown on the home page title, e.g. "Koyambedu Daily"
  tagline:   { type: String, trim: true, default: '' },                 // e.g. "Wholesale · Direct Delivery"
  localName: { type: String, trim: true, default: '' },                 // optional local-language market name (e.g. கோயம்பேடு)
  heroImage: { type: String, default: null },                           // title / banner image for this city
  accent:    { type: String, default: '' },                             // optional brand colour (hex)

  status:    { type: String, enum: ['draft', 'testing', 'live', 'paused'], default: 'draft' },
  isDefault: { type: Boolean, default: false },

  // Where this market delivers: exact pincodes and/or a circle around a centre point
  area: {
    pincodes: { type: [String], default: [] },
    center:   { lat: { type: Number, default: null }, lng: { type: Number, default: null } },
    radiusKm: { type: Number, default: 30, min: 1, max: 500 },
  },

  // Each market is a separate legal entity: its own GST registration, invoice series and address
  legal: {
    legalName: String, tradeName: String, gstin: String, pan: String, fssai: String,
    address: String, pincode: String, stateCode: String, invoicePrefix: String,
  },

  clonedFrom: { type: Schema.Types.ObjectId, ref: 'Market', default: null },
  notes:      { type: String, default: '' },
  createdBy:  { type: Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

marketSchema.index({ isDefault: 1 });

module.exports = mongoose.models.Market || mongoose.model('Market', marketSchema);
