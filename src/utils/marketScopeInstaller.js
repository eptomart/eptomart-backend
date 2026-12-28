// Require this BEFORE any model is loaded (top of server.js). Wraps mongoose.model so every Koyambedu-Daily model is market-scoped.
// Customer-wide data stays global: the wallet (usable in every market) and the business-account profiles.
const mongoose = require('mongoose');
const marketScope = require('../models/plugins/marketScope');
const { enabled } = require('./marketContext');

const GLOBAL_MODELS = new Set(['KoyambeduWallet', 'KoyambeduBusiness']);
const origModel = mongoose.model.bind(mongoose);

mongoose.model = function patchedModel(name, schema, ...rest) {
  if (enabled() && schema && typeof name === 'string' && name.startsWith('Koyambedu') && !GLOBAL_MODELS.has(name) && !schema.__marketScoped) {
    schema.__marketScoped = true;
    schema.plugin(marketScope, { uniquePerMarket: marketScope.UNIQUE_PER_MARKET[name] || [] });
  }
  return origModel(name, schema, ...rest);
};

// Old single-field unique indexes that collide as soon as a 2nd market exists — dropped once at boot (only when markets are on).
const LEGACY_INDEXES = [
  ['KoyambeduDailyExpense', 'cycle_1'], ['KoyambeduDeliverySchedule', 'date_1'], ['KoyambeduDeliverySchedule', 'dateISO_1'],
  ['KoyambeduExpenseParty', 'name_1'], ['KoyambeduProcurer', 'name_1'], ['KoyambeduProcurementShare', 'cycle_1'],
  ['KoyambeduCart', 'user_1'], ['KoyambeduProduct', 'unique_koyambedu_product_name'], ['KoyambeduProcurementChecklist', 'cycle_1_productKey_1'],
];
async function dropLegacyIndexes() {
  if (!enabled()) return;
  for (const [model, idx] of LEGACY_INDEXES) {
    try { await mongoose.model(model).collection.dropIndex(idx); console.log(`[markets] dropped legacy index ${model}.${idx}`); }
    catch (e) { /* already gone, or never existed */ }
  }
}

module.exports = { dropLegacyIndexes, LEGACY_INDEXES };
