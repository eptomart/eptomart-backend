// Predefined reasons a store owner / admin must pick when switching a category or sub-store OFF.
// Only the Super Admin edits this list; owners choose from it (never free text).
const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  text:      { type: String, required: true, trim: true, maxlength: 120 },
  isActive:  { type: Boolean, default: true },
  sortOrder: { type: Number, default: 0 },
}, { timestamps: true });
module.exports = mongoose.models.ExpressClosureReason || mongoose.model('ExpressClosureReason', schema);
