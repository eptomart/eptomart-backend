// Wholesale markets: super-admin management (list with bird's-eye stats, create, edit, status, clone, owners) + public routing by location.
const Market = require('../models/Market');
const User = require('../models/User');
const { enabled, runWithMarket } = require('../utils/marketContext');
const { clearMarketCache, allMarkets } = require('../middleware/marketContext');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const slugify = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));

function cleanBody(b = {}) {
  const o = {};
  for (const k of ['name', 'city', 'state', 'brandName', 'tagline', 'localName', 'heroImage', 'accent', 'notes']) if (b[k] !== undefined) o[k] = String(b[k] ?? '').trim();
  if (b.area) {
    o.area = {
      pincodes: [...new Set((Array.isArray(b.area.pincodes) ? b.area.pincodes : String(b.area.pincodes || '').split(/[\s,]+/)).map((p) => String(p).trim()).filter((p) => /^\d{6}$/.test(p)))],
      center: { lat: num(b.area.center?.lat), lng: num(b.area.center?.lng) },
      radiusKm: Math.min(500, Math.max(1, Number(b.area.radiusKm) || 30)),
    };
  }
  if (b.legal) {
    o.legal = {};
    for (const k of ['legalName', 'tradeName', 'gstin', 'pan', 'fssai', 'address', 'pincode', 'stateCode', 'invoicePrefix']) if (b.legal[k] !== undefined) o.legal[k] = String(b.legal[k] ?? '').trim();
  }
  return o;
}

// ── Bird's-eye numbers for one market (runs inside that market's context so the scoped models filter themselves) ──
async function statsFor(m) {
  const KoyambeduOrder = require('../models/KoyambeduOrder');
  const KoyambeduSeller = require('../models/KoyambeduSeller');
  const KoyambeduProduct = require('../models/KoyambeduProduct');
  // Same day boundary as the Koyambedu dashboard (server midnight), so these numbers always match it.
  const startIst = new Date(); startIst.setHours(0, 0, 0, 0);
  return runWithMarket({ marketId: m._id, slug: m.slug, isDefault: !!m.isDefault }, async () => {
    const OPEN = ['placed', 'pending_confirmation', 'sa_review_submitted', 'price_revision_pending'];
    const twoDaysAgo = new Date(Date.now() - 2 * 86400000);
    const [ordersToday, revenue, pending, sellers, products, stale, dispatch, deliveredToday, impact] = await Promise.all([
      KoyambeduOrder.countDocuments({ createdAt: { $gte: startIst }, paymentStatus: 'paid' }),
      KoyambeduOrder.aggregate([{ $match: { createdAt: { $gte: startIst }, paymentStatus: 'paid' } }, { $group: { _id: null, t: { $sum: '$pricing.total' } } }]),
      KoyambeduOrder.countDocuments({ paymentStatus: 'paid', orderStatus: { $in: ['placed', 'pending_confirmation', 'sa_review_submitted', 'price_revision_pending'] } }),
      KoyambeduSeller.countDocuments({}),
      KoyambeduProduct.countDocuments({ isActive: true }),
      KoyambeduOrder.countDocuments({ paymentStatus: 'paid', orderStatus: { $in: OPEN }, createdAt: { $lt: twoDaysAgo } }),
      KoyambeduOrder.countDocuments({ orderStatus: { $in: ['confirmed', 'packing'] } }),
      KoyambeduOrder.countDocuments({ orderStatus: 'delivered', deliveredAt: { $gte: startIst } }),
      require('./koyambeduController').computeKoyambeduImpact().catch(() => null),
    ]);
    return { ordersToday, revenueToday: Math.round(revenue[0]?.t || 0), pendingActions: pending, staleOpen: stale, pendingDispatch: dispatch, deliveredToday, impact, sellers, products };
  });
}

exports.listMarkets = async (req, res) => {
  const markets = await Market.find({}).sort({ isDefault: -1, createdAt: 1 }).lean();
  const scoped = enabled();
  const out = [];
  for (const m of markets) {
    let stats = null;
    try { stats = scoped || m.isDefault ? await statsFor(m) : { ordersToday: 0, revenueToday: 0, pendingActions: 0, sellers: 0, products: 0 }; } catch (e) { stats = null; }
    const owners = await User.find({ marketIds: m._id }).select('name phone').lean();
    out.push({ ...m, stats, owners });
  }
  res.json({ success: true, scoped, markets: out });
};

exports.createMarket = async (req, res) => {
  const b = cleanBody(req.body);
  if (!b.name || !b.city) return fail(res, 400, 'Market name and city are required');
  let slug = slugify(req.body.slug || b.name);
  if (!slug) return fail(res, 400, 'Enter a valid name');
  if (await Market.exists({ slug })) slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
  let m = await Market.create({ ...b, slug, brandName: b.brandName || `${b.city} Daily`, status: 'draft', createdBy: req.user._id });
  if (req.body.cloneFrom) { try { await cloneInto(req.body.cloneFrom, m); m = await Market.findById(m._id); } catch (e) { console.warn('[markets] clone:', e.message); } }
  clearMarketCache();
  res.status(201).json({ success: true, market: m });
};

exports.updateMarket = async (req, res) => {
  const b = cleanBody(req.body);
  const m = await Market.findById(req.params.id);
  if (!m) return fail(res, 404, 'Market not found');
  Object.assign(m, b);
  if (b.area) m.area = b.area;
  if (b.legal) m.legal = { ...(m.legal?.toObject?.() || {}), ...b.legal };
  await m.save();
  clearMarketCache();
  res.json({ success: true, market: m });
};

exports.setStatus = async (req, res) => {
  const { status } = req.body;
  if (!['draft', 'testing', 'live', 'paused'].includes(status)) return fail(res, 400, 'Invalid status');
  const m = await Market.findById(req.params.id);
  if (!m) return fail(res, 404, 'Market not found');
  if (m.isDefault && status !== 'live') return fail(res, 400, 'The default market must stay live');
  m.status = status; await m.save(); clearMarketCache();
  res.json({ success: true, market: m });
};

// ── Clone the SETUP of a market (never orders, customers, sellers, wallets or stock) ──
const CLONE_MODELS = ['KoyambeduCategory', 'KoyambeduDeliverySlot', 'KoyambeduSettings', 'KoyambeduComboSettings', 'KoyambeduHomeTabsSettings'];
async function cloneInto(sourceId, target) {
  const src = await Market.findById(sourceId).lean();
  if (!src) throw new Error('Source market not found');
  const mongoose = require('mongoose');
  const copied = {};
  for (const name of CLONE_MODELS) {
    const Model = mongoose.model(name);
    const docs = await runWithMarket({ marketId: src._id, slug: src.slug, isDefault: !!src.isDefault }, () => Model.find({}).lean());
    const idMap = new Map();
    const fresh = docs.map((d) => {
      const nd = { ...d }; const oldId = String(d._id);
      delete nd._id; delete nd.createdAt; delete nd.updatedAt; delete nd.__v; delete nd.market;
      if (typeof nd.key === 'string') nd.key = nd.key.split('@')[0];   // the plugin re-suffixes it for the new market
      if (name === 'KoyambeduSettings') { delete nd.paymentTestMode; delete nd.lastProductUpdateTime; delete nd.lastProductUpdateBy; delete nd.lastProductUpdateByName; }
      nd.__old = oldId; return nd;
    });
    if (!fresh.length) { copied[name] = 0; continue; }
    const created = await runWithMarket({ marketId: target._id, slug: target.slug, isDefault: false }, async () => {
      const out = [];
      for (const nd of fresh) { const old = nd.__old; delete nd.__old; const doc = await Model.create(nd); idMap.set(old, doc._id); out.push(doc); }
      if (name === 'KoyambeduCategory') for (const doc of out) if (doc.parent && idMap.has(String(doc.parent))) { doc.parent = idMap.get(String(doc.parent)); await doc.save(); }
      return out;
    });
    copied[name] = created.length;
  }
  target.clonedFrom = src._id; await target.save();
  return copied;
}
exports.cloneMarket = async (req, res) => {
  const target = await Market.findById(req.params.id);
  if (!target) return fail(res, 404, 'Market not found');
  if (!enabled()) return fail(res, 400, 'Markets are not switched on yet (set MULTI_MARKET=on on the server)');
  const copied = await cloneInto(req.body.from, target);
  res.json({ success: true, copied });
};

// ── Market owners (admins limited to one market) ──
exports.addOwner = async (req, res) => {
  if (!enabled()) return fail(res, 400, 'Markets are not switched on yet (set MULTI_MARKET=on on the server), so owners cannot be added');
  const phone = String(req.body.phone || '').replace(/\D/g, '').slice(-10);
  if (phone.length !== 10) return fail(res, 400, 'Enter a 10-digit mobile number');
  const m = await Market.findById(req.params.id);
  if (!m) return fail(res, 404, 'Market not found');
  const u = await User.findOne({ phone });
  if (!u) return fail(res, 404, 'No user with this mobile number. Ask them to sign up first.');
  if (u.role === 'superAdmin') return fail(res, 400, 'Super admins already access every market');
  if (u.role === 'seller') return fail(res, 400, 'This number is a marketplace seller. Use a different number for the market owner.');
  // An owner is NOT an admin: they stay a normal user, linked to the market via marketIds.
  // (Earlier versions made owners 'admin' with only the koyambedu permission — turn those back into plain users.)
  if (u.role === 'admin' && (u.permissions || []).every((p) => p === 'koyambedu')) { u.role = 'user'; u.permissions = []; }
  u.isActive = true;
  u.marketIds = [...new Set([...(u.marketIds || []).map(String), String(m._id)])];
  await u.save();
  res.json({ success: true, owner: { _id: u._id, name: u.name, phone: u.phone } });
};
exports.myMarkets = async (req, res) => {
  if (req.user.role === 'user' && !(req.user.marketIds || []).length) return fail(res, 403, 'Not a market owner');
  const list = await allMarkets(true);
  const ids = (req.user.marketIds || []).map(String);
  const mine = req.user.role === 'superAdmin' ? list : ids.length ? list.filter((m) => ids.includes(String(m._id))) : list.filter((m) => m.isDefault);
  res.json({ success: true, markets: mine.map((m) => ({ _id: m._id, slug: m.slug, name: m.name, city: m.city, isDefault: !!m.isDefault, status: m.status })) });
};
exports.removeOwner = async (req, res) => {
  const u = await User.findById(req.params.userId);
  if (u) {
    u.marketIds = (u.marketIds || []).filter((x) => String(x) !== String(req.params.id));
    // Pure market owner with no market left → back to a normal user.
    if (!u.marketIds.length && u.role === 'admin' && (u.permissions || []).every((p) => p === 'koyambedu')) { u.role = 'user'; u.permissions = []; }   // legacy owner-admins
    await u.save();
  }
  res.json({ success: true });
};

// ── Public ──
const pub = (m) => ({ _id: m._id, slug: m.slug, name: m.name, city: m.city, state: m.state, brandName: m.brandName || `${m.city} Daily`, localName: m.localName, tagline: m.tagline, heroImage: m.heroImage, accent: m.accent, isDefault: !!m.isDefault, status: m.status, area: m.area });
exports.publicMarkets = async (req, res) => {
  const list = (await allMarkets(true)).filter((m) => m.status === 'live');
  res.json({ success: true, enabled: enabled(), markets: list.map(pub) });
};

const km = (a, b) => {
  const R = 6371, rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
// Which market serves this customer? pincode match first, then the nearest centre within its radius.
exports.resolveMarket = async (req, res) => {
  const list = (await allMarkets(true)).filter((m) => m.status === 'live');
  const pin = String(req.query.pincode || '').trim();
  const lat = num(req.query.lat), lng = num(req.query.lng);
  let hit = pin ? list.find((m) => (m.area?.pincodes || []).includes(pin)) : null;
  let matchedBy = hit ? 'pincode' : null;
  if (!hit && lat != null && lng != null) {
    const near = list.filter((m) => m.area?.center?.lat != null && m.area?.center?.lng != null)
      .map((m) => ({ m, d: km({ lat, lng }, m.area.center) })).filter((x) => x.d <= (x.m.area.radiusKm || 30)).sort((a, b) => a.d - b.d)[0];
    if (near) { hit = near.m; matchedBy = 'distance'; }
  }
  const def = list.find((m) => m.isDefault) || null;
  if (hit) return res.json({ success: true, market: pub(hit), matchedBy });
  res.json({ success: true, market: null, comingSoon: true, fallback: def ? pub(def) : null });
};
