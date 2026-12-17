// ============================================
// UNIFIED SEARCH — one search across Eptomart Express (every store), Koyambedu Daily and the Eptomart marketplace.
//   • understands Tamil / Hindi script, Tanglish spellings, typos and translations ("பூ", "poo", "phool", "flowers")
//   • Express items are grouped per product with every store that has it (nearest / selected store first)
//   • when nothing matches well, returns SIMILAR items (same group: flowers, fruits, proteins…) instead of an empty page
// Pure scoring lives in utils/searchLang.js; this file only gathers candidates and shapes the answer.
// ============================================
const Product = require('../models/Product');
const KoyambeduProduct = require('../models/KoyambeduProduct');
const ExpressStore = require('../models/ExpressStore');
const ExpressOnlineListing = require('../models/ExpressOnlineListing');
const ExpressStoreProduct = require('../models/ExpressStoreProduct');
const { analyse, scoreText, scoreRelated, norm } = require('../utils/searchLang');

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const MAIN_FILTER = { approvalStatus: 'approved', isActive: true };
const KOY_FILTER = { isActive: true, isAvailable: true, $or: [{ approvalStatus: 'approved' }, { approvalStatus: { $exists: false } }] };
const GOOD = 0.6;    // a score at/above this is a real match; below is "near"
const MIN = 0.5;     // never show anything under this as a match

const km = (a, b) => {
  const R = 6371, rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

// In-memory pools (stale-while-revalidate): a keystroke never waits on the database — only the very first load does.
const _pools = {};
async function pool(key, loader, ttl = 120 * 1000) {
  const p = _pools[key] || (_pools[key] = { at: 0, items: null, loading: null });
  if ((!p.items || Date.now() - p.at >= ttl) && !p.loading) {
    p.loading = loader().then(items => { p.items = items; p.at = Date.now(); }).catch((e) => { console.error('[search.pool]', key, e.message); }).finally(() => { p.loading = null; });
  }
  if (!p.items) await p.loading;
  return p.items || [];
}
const expressIndex = () => pool('express', buildExpressIndex, 90 * 1000);
const koyPool = () => pool('koy', async () => (await KoyambeduProduct.find(KOY_FILTER).select('name nameTamil tags images currentPrice discountPrice price').sort({ freshArrivalDate: -1 }).limit(3000).lean())
  .map(p => ({ ...p, _tags: p._tags })));
const mainPool = () => pool('main', async () => (await Product.find(MAIN_FILTER).select('name brand tags images discountPrice currentPrice price slug').sort({ createdAt: -1 }).limit(4000).lean())
  .map(p => ({ ...p, _tags: p._tags })));
// keep pools warm so searches are always instant (called from server.js)
const warm = () => Promise.all([expressIndex(), koyPool(), mainPool()]).catch(() => {});

// ── Express index: every live online listing, grouped per product with its stores ──
async function buildExpressIndex() {
  const stores = await ExpressStore.find({ isActive: true, isArchived: false, onlineShopEnabled: true }).select('name location').lean();
  if (!stores.length) return [];
  const byStore = new Map(stores.map(s => [String(s._id), s]));
  const listings = await ExpressOnlineListing.find({ store: { $in: stores.map(s => s._id) }, isEnabled: true, price: { $ne: null } })
    .populate({ path: 'koyambeduProduct', select: 'name nameTamil images category', populate: { path: 'category', select: 'name' } })
    .populate({ path: 'product', select: 'unit name nameOverride nameTamil nameTanglish image category isCombo' }).lean();
  const sps = await ExpressStoreProduct.find({ store: { $in: stores.map(s => s._id) }, product: { $in: listings.map(l => l.product?._id).filter(Boolean) }, 'approval.status': { $in: ['pending', 'rejected'] } }).select('store product').lean();
  const notLive = new Set(sps.map(sp => `${sp.store}|${sp.product}`));
  const map = new Map();
  for (const l of listings) {
    const p = l.product; if (!p || notLive.has(`${l.store}|${p._id}`)) continue;
    const st = byStore.get(String(l.store)); if (!st) continue;
    const native = !l.koyambeduProduct, k = l.koyambeduProduct;
    const name = (!native && p.nameOverride) || (native ? p.name : k?.name); if (!name) continue;
    let it = map.get(String(p._id));
    if (!it) {
      it = { productId: String(p._id), name, nameTamil: (native ? p.nameTamil : k?.nameTamil) || p.nameTamil || '', nameTanglish: p.nameTanglish || '',
        category: native ? (p.category || '') : (k?.category?.name || ''), unit: p.unit,
        image: native ? (p.image || null) : (k?.images?.find(i => i.isPrimary)?.url || k?.images?.[0]?.url || null), stores: [] };
      map.set(String(p._id), it);
    }
    it.stores.push({ storeId: String(st._id), storeName: st.name, price: l.price, mrp: l.mrp && l.mrp > l.price ? l.mrp : null, loc: st.location?.lat != null ? { lat: st.location.lat, lng: st.location.lng } : null });
  }
  return [...map.values()];
}

const expressResult = (it, score, { lat, lng, storeId }) => {
  const here = lat != null && lng != null ? { lat: Number(lat), lng: Number(lng) } : null;
  const stores = it.stores.map(s => ({ storeId: s.storeId, storeName: s.storeName, price: s.price, mrp: s.mrp, distanceKm: here && s.loc ? Math.round(km(here, s.loc) * 10) / 10 : null }))
    .sort((a, b) => (String(b.storeId) === String(storeId)) - (String(a.storeId) === String(storeId)) || (a.distanceKm ?? 1e9) - (b.distanceKm ?? 1e9) || a.price - b.price);
  return { _id: it.productId, vertical: 'express', name: it.name, nameTamil: it.nameTamil || undefined, image: it.image, price: Math.min(...stores.map(s => s.price)), unit: it.unit,
    link: `/express/product/${it.productId}?store=${stores[0].storeId}`, stores, storeCount: stores.length, bestStoreId: stores[0].storeId, score };
};

const img0 = (p) => (p.images && p.images[0] && p.images[0].url) || null;
const kbd = (p, score) => ({ _id: p._id, vertical: 'koyambedu', name: p.name, nameTamil: p.nameTamil || undefined, image: img0(p), price: p.currentPrice || p.discountPrice || p.price || null, link: `/koyambedu/product/${p._id}`, score });
const main = (p, score) => ({ _id: p._id, vertical: 'main', name: p.name, image: img0(p), price: p.discountPrice || p.currentPrice || p.price || null, link: `/product/${p.slug}`, score });

async function unifiedSearch(q, { limit = 24, lat, lng, storeId } = {}) {
  const ctx = analyse(q);
  if (!ctx.norm) return { results: [], suggestions: [], matchQuality: 'none', interpreted: {} };
  const where = { lat, lng, storeId };

  const [exp, koy, mk] = await Promise.all([expressIndex(), koyPool(), mainPool()]);

  const matches = [], related = [];
  const take = (item, fields, build) => {
    const s = scoreText(ctx, fields);
    if (s >= MIN) matches.push(build(item, s));
    else { const r = scoreRelated(ctx, fields); if (r) related.push(build(item, r)); }
  };
  for (const it of exp) take(it, [it.name, it.nameTamil, it.nameTanglish, it.category], (x, s) => expressResult(x, s, where));
  for (const p of koy) take(p, [p.name, p.nameTamil, p._tags], (x, s) => kbd(x, s));
  for (const p of mk) take(p, [p.name, p.brand, p._tags], (x, s) => main(x, s));

  const rank = { express: 0, koyambedu: 1, main: 2 };
  matches.sort((a, b) => b.score - a.score || rank[a.vertical] - rank[b.vertical] || (b.storeCount || 0) - (a.storeCount || 0));
  const results = matches.slice(0, limit);
  const top = results[0]?.score || 0;

  // Similar items: shown beside weak matches, or alone when nothing matched — never a dead end
  let suggestions = [];
  if (top < 0.8) {
    suggestions = related.sort((a, b) => rank[a.vertical] - rank[b.vertical] || (b.storeCount || 0) - (a.storeCount || 0)).slice(0, 10);
    if (!suggestions.length && !results.length) {
      suggestions = exp.slice().sort((a, b) => b.stores.length - a.stores.length).slice(0, 8).map(it => expressResult(it, 0.1, where));   // popular items
      if (!suggestions.length) suggestions = koy.slice(0, 8).map(p => kbd(p, 0.1));
    }
  }
  const matchQuality = top >= 0.8 ? 'exact' : top >= GOOD ? 'near' : results.length ? 'weak' : (related.length ? 'related' : 'none');
  return { results, suggestions, matchQuality, interpreted: { canonical: ctx.canon, groups: ctx.groups, translated: norm(q) !== String(q).toLowerCase().trim() || ctx.canon.length > 0 && !ctx.tokens.includes(ctx.canon[0]) } };
}

const _resetIndex = () => { for (const k of Object.keys(_pools)) delete _pools[k]; };
module.exports = { unifiedSearch, expressIndex, warm, _resetIndex, MAIN_FILTER, KOY_FILTER };
