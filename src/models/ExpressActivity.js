// Eptomart Express — what a logged-in customer DID (browsing + cart changes). Orders and carts are read from their own
// collections by the admin feed, so nothing is duplicated here. Auto-deleted after 180 days.
const mongoose = require('mongoose');
const { Schema } = mongoose;
const TYPES = ['page_view', 'product_view', 'search', 'cart_set', 'cart_remove', 'cart_clear', 'checkout_view'];
const s = new Schema({
  user:      { type: Schema.Types.ObjectId, ref: 'User', required: true },
  store:     { type: Schema.Types.ObjectId, ref: 'ExpressStore', default: null },
  type:      { type: String, enum: TYPES, required: true },
  product:   { type: Schema.Types.ObjectId, ref: 'ExpressProduct' },
  name:      { type: String, maxlength: 120 },        // product name snapshot
  quantity:  Number,
  query:     { type: String, maxlength: 120 },
  page:      { type: String, maxlength: 200 },
  device:    String,
  sessionId: String,
  createdAt: { type: Date, default: Date.now },
}, { versionKey: false });
s.index({ user: 1, createdAt: -1 }); s.index({ store: 1, createdAt: -1 }); s.index({ createdAt: -1 });
s.index({ createdAt: 1 }, { expireAfterSeconds: 180 * 24 * 3600 });
module.exports = mongoose.models.ExpressActivity || mongoose.model('ExpressActivity', s);
module.exports.TYPES = TYPES;
