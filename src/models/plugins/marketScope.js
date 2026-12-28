// Mongoose plugin: scopes a model's reads/writes to the current market (see utils/marketContext).
// • queries and aggregates get a market filter; new documents get `market` stamped on; singleton `key`s get a per-market suffix.
// • Does nothing when there is no market context (jobs, webhooks, the super admin's "all markets" views) or MULTI_MARKET is off.
const mongoose = require('mongoose');
const { getCtx, scopeCondition } = require('../../utils/marketContext');

const QUERY_HOOKS = ['find', 'findOne', 'countDocuments', 'findOneAndUpdate', 'findOneAndDelete', 'findOneAndReplace', 'updateOne', 'updateMany', 'deleteOne', 'deleteMany', 'replaceOne', 'distinct'];
const keySuffix = (ctx) => `@${ctx.marketId}`;
const active = (ctx) => ctx && !ctx.bypass && ctx.marketId;

// Single-field unique indexes that must become unique PER MARKET (e.g. one delivery schedule per date per market)
const UNIQUE_PER_MARKET = {
  KoyambeduDailyExpense: ['cycle'], KoyambeduDeliverySchedule: ['date', 'dateISO'], KoyambeduExpenseParty: ['name'],
  KoyambeduProcurer: ['name'], KoyambeduProcurementShare: ['cycle'], KoyambeduCart: ['user'],
  KoyambeduProduct: ['name'], KoyambeduProcurementChecklist: ['cycle', 'productKey'],
};

function marketScope(schema, opts = {}) {
  if (!schema.path('market')) schema.add({ market: { type: mongoose.Schema.Types.ObjectId, ref: 'Market', default: undefined, index: true } });
  const hasKey = !!schema.path('key');

  for (const hook of QUERY_HOOKS) {
    schema.pre(hook, function marketQueryHook() {
      const ctx = getCtx();
      if (!active(ctx)) return;
      const f = this.getFilter() || {};
      if (Object.prototype.hasOwnProperty.call(f, 'market')) return;   // caller asked for a specific market
      if (hasKey && typeof f.key === 'string' && !ctx.isDefault && !f.key.includes('@')) f.key = f.key + keySuffix(ctx);
      this.setQuery(Object.keys(f).length ? { $and: [f, scopeCondition(ctx)] } : scopeCondition(ctx));
      if (this.getOptions().upsert && ['findOneAndUpdate', 'updateOne', 'updateMany'].includes(hook)) {
        const upd = this.getUpdate() || {};
        if (!Array.isArray(upd)) { upd.$setOnInsert = { ...(upd.$setOnInsert || {}), market: ctx.marketId }; this.setUpdate(upd); }
      }
    });
  }

  schema.pre('validate', function marketStamp() {
    const ctx = getCtx();
    if (!active(ctx) || !this.isNew) return;
    if (!this.market) this.market = ctx.marketId;
    if (hasKey && !ctx.isDefault && typeof this.key === 'string' && !this.key.includes('@')) this.key = this.key + keySuffix(ctx);
  });

  schema.pre('insertMany', function marketInsertMany(next, docs) {
    const ctx = getCtx();
    if (active(ctx)) for (const d of (Array.isArray(docs) ? docs : [docs])) { if (d && !d.market) d.market = ctx.marketId; }
    next();
  });

  schema.pre('aggregate', function marketAggregate() {
    const ctx = getCtx();
    if (!active(ctx)) return;
    const p = this.pipeline();
    const first = p[0] || {};
    const at = (first.$geoNear || first.$search || first.$vectorSearch) ? 1 : 0;
    p.splice(at, 0, { $match: scopeCondition(ctx) });
  });

  // Unique-per-market: turn  {name:1} unique  into  {market:1,name:1} unique
  const fields = opts.uniquePerMarket || [];
  if (fields.length) {
    const orig = schema.indexes.bind(schema);
    schema.indexes = function marketIndexes() {
      return orig().map(([keys, o]) => {
        const ks = Object.keys(keys);
        const hit = o && o.unique && ks.every((k) => fields.includes(k)) && !ks.includes('market');
        return hit ? [{ market: 1, ...keys }, { ...o, ...(o.name ? { name: `${o.name}_market` } : {}) }] : [keys, o];
      });
    };
  }
}

marketScope.UNIQUE_PER_MARKET = UNIQUE_PER_MARKET;
module.exports = marketScope;
