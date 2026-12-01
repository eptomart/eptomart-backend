// ============================================
// A88 — Koyambedu-side "super store": central inventory for all Eptomart + Express stores.
// Stock is held as purchase LOTS so every kg carries its true landing cost:
//     landing = purchase rate per graded kg + that day's shared overhead per kg
// All new, additive collections — nothing existing is changed by these models.
// ============================================
const mongoose = require('mongoose');
const { Schema } = mongoose;

// One sellable line: a Koyambedu product (+ grade). Inherited automatically from Koyambedu Daily.
const itemSchema = new Schema({
  product:   { type: Schema.Types.ObjectId, ref: 'KoyambeduProduct', required: true },
  gradeKey:  { type: String, default: '' },            // '' = ungraded product
  name:      { type: String, required: true },
  unit:      { type: String, default: 'kg' },
  stockQty:  { type: Number, default: 0 },             // cached sum of lot.qtyLeft
  isActive:  { type: Boolean, default: true },
}, { timestamps: true });
itemSchema.index({ product: 1, gradeKey: 1 }, { unique: true });

// Stock lot created by a purchase line (one per graded item)
const lotSchema = new Schema({
  item:        { type: Schema.Types.ObjectId, ref: 'A88Item', required: true, index: true },
  purchase:    { type: Schema.Types.ObjectId, ref: 'A88Purchase', required: true },
  date:        { type: String, required: true, index: true },   // YYYY-MM-DD purchase day
  qtyIn:       { type: Number, required: true, min: 0 },
  qtyLeft:     { type: Number, required: true, min: 0 },
  buyRate:     { type: Number, required: true, min: 0 },        // ₹ per graded kg (purchase cost ÷ graded kg)
  overheadPerKg: { type: Number, default: 0 },                  // set when the day is settled
  settled:     { type: Boolean, default: false },
}, { timestamps: true });
lotSchema.index({ item: 1, date: 1, createdAt: 1 });

// Daily purchase entry for one product: bought qty, weight before grading, weight per grade after grading
const purchaseSchema = new Schema({
  date:          { type: String, required: true, index: true },
  product:       { type: Schema.Types.ObjectId, ref: 'KoyambeduProduct', required: true },
  name:          String,
  unit:          { type: String, default: 'kg' },
  purchasedQty:  { type: Number, required: true, min: 0 },      // quantity bought (kg)
  weightBefore:  { type: Number, required: true, min: 0 },      // weight before grading (kg)
  rate:          { type: Number, required: true, min: 0 },      // ₹ per kg bought
  totalCost:     { type: Number, required: true, min: 0 },      // rate × weightBefore
  lines: [{
    item:        { type: Schema.Types.ObjectId, ref: 'A88Item' },
    gradeKey:    { type: String, default: '' },
    weightAfter: { type: Number, min: 0 },                      // weight after grading (kg)
    lot:         { type: Schema.Types.ObjectId, ref: 'A88Lot' },
  }],
  note:          String,
  enteredBy:     { type: Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

// Day settlement: shared expenses ÷ total kg purchased = overhead ₹/kg added to every kg of that day
const settlementSchema = new Schema({
  date:        { type: String, required: true, unique: true },
  loadman:     { type: Number, default: 0, min: 0 },
  eb:          { type: Number, default: 0, min: 0 },
  rent:        { type: Number, default: 0, min: 0 },
  other:       { type: Number, default: 0, min: 0 },
  totalExpense:{ type: Number, default: 0 },
  totalKg:     { type: Number, default: 0 },
  perKg:       { type: Number, default: 0 },
  settledAt:   Date,
  settledBy:   { type: Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

// Super store = a billed party. kind 'koyambedu': Koyambedu Daily customers whose mobile is listed
// order WITHOUT the payment gateway and draw A88 stock. kind 'express': an Express store linked to A88.
const storeSchema = new Schema({
  name:         { type: String, required: true, trim: true },
  kind:         { type: String, enum: ['koyambedu', 'express'], default: 'koyambedu' },
  mobiles:      [{ type: String, trim: true }],                 // 10-digit numbers (koyambedu kind)
  expressStore: { type: Schema.Types.ObjectId, ref: 'ExpressStore', default: null }, // express kind
  isActive:     { type: Boolean, default: true },
}, { timestamps: true });
storeSchema.index({ mobiles: 1 });

// Every stock-out (order or transfer) with the exact lots used, so billing uses true landing cost
const movementSchema = new Schema({
  date:    { type: String, required: true, index: true },
  type:    { type: String, enum: ['order', 'transfer'], required: true },
  party:   { type: Schema.Types.ObjectId, ref: 'A88Store', required: true, index: true },
  order:   { type: Schema.Types.ObjectId, ref: 'KoyambeduOrder', default: null },
  orderId: String,
  lines: [{
    item: { type: Schema.Types.ObjectId, ref: 'A88Item' },
    name: String, unit: String, qty: Number,
    taken: Number,                       // actually drawn from stock (qty − short)
    short: { type: Number, default: 0 }, // waiting for A88 to be refilled
    lots: [{ lot: { type: Schema.Types.ObjectId, ref: 'A88Lot' }, qty: Number }],
  }],
  pendingRefill: { type: Boolean, default: false, index: true }, // some qty is waiting for stock
  cancelReason:  String,
  billed:  { type: Boolean, default: false, index: true },
  bill:    { type: Schema.Types.ObjectId, ref: 'A88Bill', default: null },
  reversed:{ type: Boolean, default: false },
}, { timestamps: true });

// Bill raised to a party for stock drawn at landing cost; tick `settled` when they have paid A88
const billSchema = new Schema({
  billNo:   { type: String, required: true, unique: true },
  date:     { type: String, required: true, index: true },
  party:    { type: Schema.Types.ObjectId, ref: 'A88Store', required: true, index: true },
  partyName:String,
  lines: [{ name: String, unit: String, qty: Number, rate: Number, amount: Number }],
  total:    { type: Number, default: 0 },
  settled:  { type: Boolean, default: false },
  settledAt:Date,
  settledBy:{ type: Schema.Types.ObjectId, ref: 'User' },
  note:     String,
}, { timestamps: true });

module.exports = {
  A88Item:       mongoose.models.A88Item       || mongoose.model('A88Item', itemSchema),
  A88Lot:        mongoose.models.A88Lot        || mongoose.model('A88Lot', lotSchema),
  A88Purchase:   mongoose.models.A88Purchase   || mongoose.model('A88Purchase', purchaseSchema),
  A88Settlement: mongoose.models.A88Settlement || mongoose.model('A88Settlement', settlementSchema),
  A88Store:      mongoose.models.A88Store      || mongoose.model('A88Store', storeSchema),
  A88Movement:   mongoose.models.A88Movement   || mongoose.model('A88Movement', movementSchema),
  A88Bill:       mongoose.models.A88Bill       || mongoose.model('A88Bill', billSchema),
};
