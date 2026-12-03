// Festival / seasonal theme for the whole Eptomart app (web, Android and iPhone all load the same site).
// Admin creates as many as they like and activates one; optional date window lets a theme switch itself on/off.
const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  name:   { type: String, required: true, trim: true, maxlength: 60 },
  emoji:  { type: String, trim: true, maxlength: 8, default: '🎉' },

  // Brand colours (hex). The app derives the full 50–900 shade scale from each.
  primary: { type: String, default: '#f4941c' },   // main brand colour (buttons, highlights)
  accent:  { type: String, default: '#4f46e5' },   // secondary / Express colour
  dark:    { type: String, default: '#0b1928' },   // headers, dark surfaces
  pageBg:  { type: String, default: '' },          // optional soft page tint (blank = normal)

  banner: {
    enabled: { type: Boolean, default: true },
    text:    { type: String, trim: true, maxlength: 140, default: '' },   // e.g. "🎄 Merry Christmas! Free delivery on orders above ₹499"
    link:    { type: String, trim: true, default: '' },
  },

  // Light animation layered over the pages (never blocks taps; off for reduced-motion users)
  effect:          { type: String, enum: ['none', 'snow', 'confetti', 'sparkle', 'lanterns', 'hearts', 'flowers'], default: 'none' },
  effectIntensity: { type: String, enum: ['low', 'medium'], default: 'low' },

  // Optional schedule: the theme applies by itself between these dates when autoApply is on.
  autoApply: { type: Boolean, default: false },
  startAt:   { type: Date, default: null },
  endAt:     { type: Date, default: null },

  isActive:  { type: Boolean, default: false },    // manually selected by admin (wins over schedules)
  createdBy: { type: String, default: null },
}, { timestamps: true });

module.exports = mongoose.models.AppTheme || mongoose.model('AppTheme', schema);
