// Customer's saved shopping list / weekly basket. Optional weekly reminder (day + hour, IST) — it only
// reminds; the customer still confirms and pays, so nothing is ever charged automatically.
const mongoose = require('mongoose');
const { Schema } = mongoose;
const expressListSchema = new Schema({
  user: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  name: { type: String, required: true, trim: true, maxlength: 60 },
  store: { type: Schema.Types.ObjectId, ref: 'ExpressStore', default: null },
  items: [{ product: { type: Schema.Types.ObjectId, ref: 'ExpressProduct', required: true }, name: String, unit: String, quantity: { type: Number, default: 1, min: 0.1 } }],
  reminder: { enabled: { type: Boolean, default: false }, dayOfWeek: { type: Number, min: 0, max: 6, default: 6 }, hour: { type: Number, min: 0, max: 23, default: 7 }, lastSentOn: { type: String, default: null } },
}, { timestamps: true });
module.exports = mongoose.model('ExpressList', expressListSchema);
