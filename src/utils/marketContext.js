// Per-request "current market" (AsyncLocalStorage). When MULTI_MARKET is not "on", everything here is a no-op, so the app
// behaves exactly as it did before markets existed.
const { AsyncLocalStorage } = require('async_hooks');
const als = new AsyncLocalStorage();

const enabled = () => String(process.env.MULTI_MARKET || '').toLowerCase() === 'on';
const getCtx = () => (enabled() ? als.getStore() : undefined);
const runWithMarket = (ctx, fn) => als.run(ctx, fn);
const bypassMarket = (fn) => als.run({ bypass: true }, fn);   // see every market (reports, jobs)

// The condition every scoped query gets. The default market also owns legacy documents that have no `market` yet.
const scopeCondition = (ctx) => (ctx.isDefault ? { market: { $in: [ctx.marketId, null] } } : { market: ctx.marketId });

module.exports = { als, enabled, getCtx, runWithMarket, bypassMarket, scopeCondition };
