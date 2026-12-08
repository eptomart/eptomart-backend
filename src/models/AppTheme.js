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
  secondary: { type: String, default: '' },        // optional: recolours the app's green (blank = keep Eptomart green)

  // Festive "properties" (all optional)
  badge:     { type: String, trim: true, maxlength: 30, default: '' },   // pill beside the logo, e.g. "🎄 Holiday Season"
  logoEmoji: { type: String, trim: true, maxlength: 8, default: '' },    // perched on the logo corner, e.g. 🎅
  ornament:  { type: String, trim: true, maxlength: 8, default: '' },    // tiny festive icon on every category icon, e.g. ⭐
  lights:    { type: Boolean, default: false },                            // twinkling string lights under the header
  iconTint:  { type: Boolean, default: false },                           // category icons use the theme's colours

  banner: {
    enabled: { type: Boolean, default: true },
    text:    { type: String, trim: true, maxlength: 140, default: '' },   // e.g. "🎄 Merry Christmas! Free delivery on orders above ₹499"
    link:    { type: String, trim: true, default: '' },
  },

  // Light animation layered over the pages (never blocks taps; off for reduced-motion users)
  effect:          { type: String, enum: ['none', 'snow', 'confetti', 'sparkle', 'lanterns', 'hearts', 'flowers'], default: 'none' },
  effectIntensity: { type: String, enum: ['low', 'medium'], default: 'low' },

  // Festive mascot that flies across the home screen now and then; tapping it shows the message (e.g. a coupon code)
  mascot:        { type: String, enum: ['none', 'santa'], default: 'none' },
  mascotImage:   { type: String, trim: true, maxlength: 400, default: '' },   // optional custom artwork (transparent PNG/WebP URL) shown instead of the built-in Santa
  // Santa's gifts: up to 5 flat-off promo codes, generated automatically when the theme is saved/enabled. Tapping Santa hands out one at random.
  gifts: {
    type: [{
      amount:   { type: Number, required: true, min: 1, max: 5000 },    // flat ₹ off
      minOrder: { type: Number, default: 0, min: 0 },                    // minimum order value
      code:     { type: String, default: '' },                           // generated, e.g. SANTA-7K3QX
      couponId: { type: mongoose.Schema.Types.ObjectId, default: null },
    }],
    default: [],
  },
  giftMaxUses: { type: Number, default: 300, min: 1 },                   // how many times each code can be used overall
  mascotMessage: { type: String, trim: true, maxlength: 240, default: '' },

  // Optional schedule: the theme applies by itself between these dates when autoApply is on.
  autoApply: { type: Boolean, default: false },
  startAt:   { type: Date, default: null },
  endAt:     { type: Date, default: null },

  isActive:  { type: Boolean, default: false },    // manually selected by admin (wins over schedules)
  createdBy: { type: String, default: null },
}, { timestamps: true });

module.exports = mongoose.models.AppTheme || mongoose.model('AppTheme', schema);
