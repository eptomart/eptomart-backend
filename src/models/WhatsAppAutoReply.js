// Singleton settings for the automatic WhatsApp reply (greeting + optional away message), plus a tiny per-number log so a customer
// is not auto-replied to on every message.
const mongoose = require('mongoose');

const settingsSchema = new mongoose.Schema({
  key: { type: String, default: 'main', unique: true },
  enabled: { type: Boolean, default: true },
  greeting: { type: String, default: "Thanks for contacting Eptomart! 🙏 We've received your message and our team will reply shortly.\n\nTo track an order, open My Orders in the Eptomart app." },
  awayEnabled: { type: Boolean, default: false },
  awayText: { type: String, default: "Thanks for messaging Eptomart! We're away right now and will reply when we're back. You can track your orders anytime in the Eptomart app." },
  openHour: { type: Number, default: 8, min: 0, max: 23 },    // IST, inclusive
  closeHour: { type: Number, default: 21, min: 1, max: 24 },  // IST, exclusive
  cooldownHours: { type: Number, default: 12, min: 1, max: 168 },
}, { timestamps: true });

const logSchema = new mongoose.Schema({
  from: { type: String, index: true },
  at: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 8 },   // auto-cleaned after 8 days
});

module.exports = {
  Settings: mongoose.models.WhatsAppAutoReplySettings || mongoose.model('WhatsAppAutoReplySettings', settingsSchema),
  ReplyLog: mongoose.models.WhatsAppAutoReplyLog || mongoose.model('WhatsAppAutoReplyLog', logSchema),
};
