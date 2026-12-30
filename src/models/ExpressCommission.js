// EPTOMART EXPRESS — a store's platform fee terms. Kept apart from ExpressStore so they never reach customer or
// owner-editable store data. No row = the standard 10% with no discount.
const mongoose = require('mongoose');

const expressCommissionSchema = new mongoose.Schema({
  store:       { type: mongoose.Schema.Types.ObjectId, ref: 'ExpressStore', required: true, unique: true },
  feePct:      { type: Number, default: 10, min: 10, max: 100 },   // % of order value; 10 is the minimum
  discountPct: { type: Number, default: 0, min: 0, max: 100 },     // percentage points off feePct (10 − 2 = 8% charged)
  updatedBy:   { type: String, default: null },
}, { timestamps: true });

module.exports = mongoose.models.ExpressCommission || mongoose.model('ExpressCommission', expressCommissionSchema);
