// Express product category. store = null → shared (admin-created, visible to every store);
// store = <id> → that store's own category. Products keep the category NAME (ExpressProduct.category),
// so the customer shop and existing data keep working unchanged.
const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  name:      { type: String, required: true, trim: true, maxlength: 60 },
  store:     { type: mongoose.Schema.Types.ObjectId, ref: 'ExpressStore', default: null, index: true },
  sortOrder: { type: Number, default: 0 },
  isActive:  { type: Boolean, default: true },
  createdBy: { type: String, default: null },
}, { timestamps: true });

schema.index({ store: 1, name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });

module.exports = mongoose.models.ExpressCategory || mongoose.model('ExpressCategory', schema);
