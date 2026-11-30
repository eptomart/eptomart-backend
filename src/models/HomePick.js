// "Top picks today" on the Eptomart home page — Super Admin curated, one list that
// can mix Koyambedu Daily products and Express store listings. Customers never see
// which vertical an item belongs to.
const mongoose = require('mongoose');
const { Schema } = mongoose;

const homePickSchema = new Schema({
  kind:             { type: String, enum: ['koyambedu', 'express'], required: true },
  koyambeduProduct: { type: Schema.Types.ObjectId, ref: 'KoyambeduProduct' },   // kind = koyambedu
  expressListing:   { type: Schema.Types.ObjectId, ref: 'ExpressOnlineListing' }, // kind = express (store + product + price)
  sortOrder:        { type: Number, default: 0 },
  isActive:         { type: Boolean, default: true },
  startsAt:         { type: Date, default: null },
  endsAt:           { type: Date, default: null },
  createdBy:        { type: Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

homePickSchema.index({ sortOrder: 1, createdAt: 1 });

module.exports = mongoose.model('HomePick', homePickSchema);
