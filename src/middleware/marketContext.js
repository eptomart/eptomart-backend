// Decides which market a /api/koyambedu request is for and runs the rest of the request inside that market's context.
//   x-market-id: <id or slug>  (customers: the market they picked; admins: the market they opened)  →  otherwise the default market.
// Also: a market's own admin/owner may only open THEIR market(s).
const Market = require('../models/Market');
const { enabled, runWithMarket, getCtx } = require('../utils/marketContext');

let cache = { at: 0, list: [] };
const TTL = 30 * 1000;
async function allMarkets(force = false) {
  if (!force && Date.now() - cache.at < TTL && cache.list.length) return cache.list;
  cache = { at: Date.now(), list: await Market.find({}).lean() };
  return cache.list;
}
const clearMarketCache = () => { cache = { at: 0, list: [] }; };

async function defaultMarket() {
  const list = await allMarkets();
  return list.find((m) => m.isDefault) || list[0] || null;
}

async function ensureDefaultMarket() {
  try {
    if (await Market.exists({})) return;
    await Market.create({ name: 'Chennai – Koyambedu', slug: 'chennai-koyambedu', city: 'Chennai', state: 'Tamil Nadu', brandName: 'Koyambedu Daily',
      localName: 'கோயம்பேடு', tagline: 'Wholesale · Direct Delivery', status: 'live', isDefault: true, area: { radiusKm: 40, pincodes: [] } });
    clearMarketCache();
    console.log('[markets] default market created: Chennai – Koyambedu');
  } catch (e) { console.warn('[markets] ensureDefaultMarket:', e.message); }
}

// Sellers, seller-admins and procurement managers belong to exactly one market: find it from their login so no header is needed.
async function staffMarket(req, list) {
  try {
    if (!/^\/api\/koyambedu\/(seller|seller-admin|procurement)/i.test(req.originalUrl || '')) return null;
    const h = req.headers.authorization || '';
    if (!h.startsWith('Bearer ')) return null;
    const decoded = require('jsonwebtoken').verify(h.slice(7), process.env.JWT_SECRET);
    const { bypassMarket } = require('../utils/marketContext');
    const mongoose = require('mongoose');
    const id = decoded.id;
    const found = await bypassMarket(async () => {
      const [sel, adm, pm] = await Promise.all([
        mongoose.model('KoyambeduSeller').findOne({ user: id }).select('market').lean(),
        mongoose.model('KoyambeduSellerAdmin').findOne({ user: id }).select('market').lean(),
        mongoose.model('KoyambeduProcurementManager').findById(id).select('market').lean().catch(() => null),
      ]);
      return sel?.market || adm?.market || pm?.market || null;
    });
    return found ? list.find((x) => String(x._id) === String(found)) || null : null;
  } catch { return null; }
}

async function marketContext(req, res, next) {
  if (!enabled()) return next();
  try {
    const list = await allMarkets();
    if (!list.length) return next();
    const ref = String(req.headers['x-market-id'] || '').trim();
    let m = ref && list.find((x) => String(x._id) === ref || x.slug === ref.toLowerCase());
    if (!m) m = await staffMarket(req, list);
    if (!m) m = list.find((x) => x.isDefault) || list[0];
    req.market = m;
    return runWithMarket({ marketId: m._id, slug: m.slug, isDefault: !!m.isDefault }, () => next());
  } catch (e) { console.warn('[markets] context:', e.message); return next(); }
}

/** Called by `protect` after the user is known. Returns an error object or null. */
function checkMarketAccess(req) {
  const ctx = getCtx();
  if (!ctx || !req.user) return null;
  if (!/^\/api\/koyambedu\/(admin|procurement)/i.test(req.originalUrl || '')) return null;
  const owner = req.user.role === 'user' && (req.user.marketIds || []).length > 0;   // market owner = normal user linked to a market
  if (req.user.role !== 'admin' && !owner) return null;  // super admin: every market; sellers/customers are scoped by their own data
  const allowed = (req.user.marketIds || []).map(String);
  const ok = allowed.length ? allowed.includes(String(ctx.marketId)) : ctx.isDefault;   // legacy admins = Chennai only
  return ok ? null : { status: 403, message: 'You do not have access to this market' };
}

module.exports = { marketContext, checkMarketAccess, ensureDefaultMarket, allMarkets, defaultMarket, clearMarketCache };
