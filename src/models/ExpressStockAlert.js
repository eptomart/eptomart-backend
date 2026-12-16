// "Notify me when back in stock" request for one product at one store.
const mongoose = require('mongoose');
const { Schema } = mongoose;
const s = new Schema({
  user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  store: { type: Schema.Types.ObjectId, ref: 'ExpressStore', required: true },
  product: { type: Schema.Types.ObjectId, ref: 'ExpressProduct', required: true },
  notifiedAt: { type: Date, default: null },
}, { timestamps: true });
s.index({ user: 1, store: 1, product: 1 }, { unique: true });
s.index({ store: 1, product: 1, notifiedAt: 1 });
module.exports = mongoose.model('ExpressStockAlert', s);
