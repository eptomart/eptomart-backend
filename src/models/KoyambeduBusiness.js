// Registered-business programme for Koyambedu Daily: master switch + banner text, enquiry leads,
// and the admin-curated list of business customers (special discount + optional Pay on Delivery).
const mongoose = require('mongoose');
const { Schema } = mongoose;

const configSchema = new Schema({
  key:        { type: String, default: 'default', unique: true },
  enabled:    { type: Boolean, default: false },      // MASTER SWITCH — off = banner, form, POD and discounts all disabled
  bannerTitle:{ type: String, default: 'Registered business? Get special offers', trim: true, maxlength: 80 },
  bannerText: { type: String, default: 'Special prices and pay-on-delivery for hotels, caterers, retailers & institutions.', trim: true, maxlength: 160 },
  // How the banner looks on the home screens — chosen by the admin
  bannerStyle:{ type: String, enum: ['strip', 'hero', 'tile', 'carousel', 'floating'], default: 'hero' },
  updatedBy:  { type: String, default: '' },
}, { timestamps: true });

const leadSchema = new Schema({
  contactName:  { type: String, required: true, trim: true, maxlength: 80 },
  businessName: { type: String, required: true, trim: true, maxlength: 120 },
  businessType: { type: String, default: '', trim: true, maxlength: 60 },   // hotel, caterer, retailer…
  phone:        { type: String, required: true, trim: true },
  email:        { type: String, default: '', trim: true, maxlength: 120 },
  city:         { type: String, default: '', trim: true, maxlength: 60 },
  gstin:        { type: String, default: '', trim: true, uppercase: true, maxlength: 20 },
  monthlyVolume:{ type: String, default: '', trim: true, maxlength: 60 },
  message:      { type: String, default: '', trim: true, maxlength: 600 },
  user:         { type: Schema.Types.ObjectId, ref: 'User', default: null },
  status:       { type: String, enum: ['new', 'contacted', 'approved', 'rejected'], default: 'new', index: true },
  adminNotes:   { type: String, default: '' },
  customer:     { type: Schema.Types.ObjectId, ref: 'KoyambeduBusinessCustomer', default: null },
}, { timestamps: true });

const customerSchema = new Schema({
  phone:        { type: String, required: true, unique: true },   // last 10 digits — matches the customer's account by phone, even before they sign up
  name:         { type: String, default: '', trim: true },
  businessName: { type: String, default: '', trim: true },
  isActive:     { type: Boolean, default: true },
  // Special discount on the item subtotal
  discountType:  { type: String, enum: ['none', 'percent', 'flat'], default: 'none' },
  discountValue: { type: Number, default: 0, min: 0 },
  maxDiscount:   { type: Number, default: 0, min: 0 },            // cap for percent (0 = no cap)
  minOrderValue: { type: Number, default: 0, min: 0 },            // discount applies from this subtotal
  // Pay on delivery
  payOnDelivery:    { type: Boolean, default: false },
  podMaxOrderValue: { type: Number, default: 0, min: 0 },          // 0 = no limit; above this the customer pays online
  notes:        { type: String, default: '' },
  addedBy:      { type: String, default: '' },
}, { timestamps: true });

module.exports = {
  BusinessConfig:   mongoose.models.KoyambeduBusinessConfig   || mongoose.model('KoyambeduBusinessConfig', configSchema),
  BusinessLead:     mongoose.models.KoyambeduBusinessLead     || mongoose.model('KoyambeduBusinessLead', leadSchema),
  BusinessCustomer: mongoose.models.KoyambeduBusinessCustomer || mongoose.model('KoyambeduBusinessCustomer', customerSchema),
};
