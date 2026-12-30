// EPTOMART EXPRESS — where the daily accounts start and which day was closed last (a single row).
const mongoose = require('mongoose');

const expressSettlementStateSchema = new mongoose.Schema({
  key:           { type: String, default: 'default', unique: true },
  startISO:      { type: String, required: true },     // orders placed before this day are never settled here
  lastClosedISO: { type: String, default: null },
}, { timestamps: true });

module.exports = mongoose.models.ExpressSettlementState || mongoose.model('ExpressSettlementState', expressSettlementStateSchema);
