// ============================================
// KOYAMBEDU PROCUREMENT MANAGER
// A separate login (user ID + password) created by the Super Admin. It can only open the
// procurement portal (procurement list + checklist + order printing) — nothing else in the
// admin panel, and no customer phone numbers anywhere.
// ============================================
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { Schema } = mongoose;

const schema = new Schema({
  name:      { type: String, required: true, trim: true, maxlength: 80 },
  username:  { type: String, required: true, unique: true, lowercase: true, trim: true, minlength: 3, maxlength: 40 },
  password:  { type: String, required: true, select: false },
  isActive:  { type: Boolean, default: true },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  lastLoginAt: Date,
}, { timestamps: true });

schema.pre('save', async function (next) {
  if (!this.isModified('password')) return next();
  this.password = await bcrypt.hash(this.password, 10);
  next();
});
schema.methods.matchPassword = function (candidate) { return bcrypt.compare(String(candidate || ''), this.password); };

module.exports = mongoose.models.KoyambeduProcurementManager || mongoose.model('KoyambeduProcurementManager', schema);
