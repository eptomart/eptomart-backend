// ============================================
// EXPRESS SUB-STORES — Super Admin configuration, store-owner management, public shape and reporting.
// A sub-store is a grouping layer inside an Express store (Proteins, Flowers, Fruits & Vegetables…).
// Nothing here touches carts, checkout or payments: a mixed cart stays ONE order whose lines carry their sub-store.
// ============================================
const mongoose = require('mongoose');
const ExpressSubStore = require('../models/ExpressSubStore');
const ExpressStore = require('../models/ExpressStore');
const ExpressStoreProduct = require('../models/ExpressStoreProduct');
const ExpressOrder = require('../models/ExpressOrder');
const { buildOrderFilter } = require('../utils/expressOrderQuery');

const fail = (res, status, message) => res.status(status).json({ success: false, message });
const isId = (v) => /^[a-f\d]{24}$/i.test(String(v || ''));
const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const url = (v) => { const s = clip(v, 500); return s === '' || /^(https?:\/\/|\/)/i.test(s) ? s : ''; };
const slugify = (s) => clip(s, 60).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'sub-store';
const bust = (storeId) => { try { require('./expressCustomerController').clearCatalogueCache?.(storeId); } catch { /* cache is best-effort */ } };

async function uniqueSlug(name, exceptId) {
  const base = slugify(name); let slug = base;
  for (let i = 2; i < 50; i++) {
    const hit = await ExpressSubStore.findOne({ slug }).select('_id').lean();
    if (!hit || String(hit._id) === String(exceptId)) return slug;
    slug = `${base}-${i}`;
  }
  return `${base}-${Date.now().toString(36)}`;
}

// ── Super Admin: definitions ────────────────────────────────────────────
const listDefs = async (req, res) => {
  const defs = await ExpressSubStore.find().sort({ sortOrder: 1, name: 1 }).lean();
  const used = await ExpressStore.find({ 'subStores.assignments.0': { $exists: true } }).select('name subStores.assignments.subStore').lean();
  res.json({ success: true, subStores: defs.map(d => ({ ...d, usedBy: used.filter(s => (s.subStores?.assignments || []).some(a => String(a.subStore) === String(d._id))).map(s => ({ _id: s._id, name: s.name })) })) });
};

const cleanDef = (b, partial = false) => {
  const o = {};
  if (b.name !== undefined || !partial) { o.name = clip(b.name, 60); if (!o.name) return { error: 'Sub-store name is required' }; }
  if (b.description !== undefined) o.description = clip(b.description, 200);
  if (b.banner !== undefined) o.banner = url(b.banner);
  if (b.thumbnail !== undefined) o.thumbnail = url(b.thumbnail);
  if (b.accent !== undefined) o.accent = /^#[0-9a-f]{6}$/i.test(String(b.accent)) ? b.accent : '#16a34a';
  if (b.emoji !== undefined) o.emoji = clip(b.emoji, 4);
  if (b.sortOrder !== undefined) o.sortOrder = Math.round(Number(b.sortOrder) || 0);
  if (b.isActive !== undefined) o.isActive = !!b.isActive;
  if (b.separateCheckout !== undefined) o.separateCheckout = !!b.separateCheckout;
  if (b.askGiftMessage !== undefined) o.askGiftMessage = !!b.askGiftMessage;
  if (b.deliveryMode !== undefined) {
    if (!['same_day', 'prebook', 'both'].includes(b.deliveryMode)) return { error: 'Choose same-day, pre-book or both' };
    o.deliveryMode = b.deliveryMode;
  }
  if (b.prebookMinDays !== undefined || b.prebookMaxDays !== undefined) {
    const mn = Math.min(14, Math.max(1, Math.round(Number(b.prebookMinDays) || 1)));
    const mx = Math.min(30, Math.max(mn, Math.round(Number(b.prebookMaxDays) || mn)));
    o.prebookMinDays = mn; o.prebookMaxDays = mx;
  }
  return { o };
};

const createDef = async (req, res) => {
  try {
    const { o, error } = cleanDef(req.body || {}); if (error) return fail(res, 400, error);
    const d = await ExpressSubStore.create({ ...o, slug: await uniqueSlug(o.name), createdBy: req.user?.name || 'Admin' });
    res.status(201).json({ success: true, subStore: d });
  } catch (e) { console.error('[subStore.create]', e.message); fail(res, 500, 'Could not create the sub-store'); }
};

const updateDef = async (req, res) => {
  try {
    if (!isId(req.params.id)) return fail(res, 400, 'Invalid sub-store');
    const { o, error } = cleanDef(req.body || {}, true); if (error) return fail(res, 400, error);
    const d = await ExpressSubStore.findById(req.params.id); if (!d) return fail(res, 404, 'Sub-store not found');
    if (o.name && o.name !== d.name) o.slug = await uniqueSlug(o.name, d._id);
    Object.assign(d, o); await d.save();
    // "Apply to all stores now": push this sub-store's delivery rule onto every store that already uses it
    let applied = 0;
    if ((req.body || {}).applyToAll === true) {
      const r = await ExpressStore.updateMany(
        { 'subStores.assignments.subStore': d._id },
        { $set: { 'subStores.assignments.$[a].deliveryMode': d.deliveryMode || 'same_day', 'subStores.assignments.$[a].prebookMinDays': d.prebookMinDays || 1, 'subStores.assignments.$[a].prebookMaxDays': Math.max(d.prebookMinDays || 1, d.prebookMaxDays || 3) } },
        { arrayFilters: [{ 'a.subStore': d._id }] },
      );
      applied = r.modifiedCount ?? r.nModified ?? 0;
    }
    const stores = await ExpressStore.find({ 'subStores.assignments.subStore': d._id }).select('_id').lean(); stores.forEach(s => bust(s._id));
    res.json({ success: true, subStore: d, applied });
  } catch (e) { console.error('[subStore.update]', e.message); fail(res, 500, 'Could not update the sub-store'); }
};

// Delete: removed from every store; its products go back to that store's main shop (nothing is lost)
const deleteDef = async (req, res) => {
  try {
    if (!isId(req.params.id)) return fail(res, 400, 'Invalid sub-store');
    const id = new mongoose.Types.ObjectId(req.params.id);
    const stores = await ExpressStore.find({ 'subStores.assignments.subStore': id }).select('_id').lean();
    await ExpressStore.updateMany({ 'subStores.assignments.subStore': id }, { $pull: { 'subStores.assignments': { subStore: id } } });
    const moved = await ExpressStoreProduct.updateMany({ subStore: id }, { $set: { subStore: null } });
    await ExpressSubStore.deleteOne({ _id: id });
    stores.forEach(s => bust(s._id));
    res.json({ success: true, productsReturnedToMainShop: moved.modifiedCount || 0 });
  } catch (e) { console.error('[subStore.delete]', e.message); fail(res, 500, 'Could not delete the sub-store'); }
};

// ── Per-store configuration (Super Admin) ────────────────────────────────
async function storeConfig(storeId) {
  const store = await ExpressStore.findById(storeId).select('name subStores').lean();
  if (!store) return null;
  const cfg = store.subStores || {};
  const defs = await ExpressSubStore.find({ _id: { $in: (cfg.assignments || []).map(a => a.subStore) } }).lean();
  const counts = await ExpressStoreProduct.aggregate([{ $match: { store: store._id, subStore: { $ne: null } } }, { $group: { _id: '$subStore', n: { $sum: 1 } } }]);
  const cnt = Object.fromEntries(counts.map(c => [String(c._id), c.n]));
  const assignments = (cfg.assignments || []).map(a => {
    const d = defs.find(x => String(x._id) === String(a.subStore)); if (!d) return null;
    return { subStore: String(a.subStore), name: d.name, slug: d.slug, emoji: d.emoji, accent: d.accent, defActive: d.isActive,
      isVisible: a.isVisible !== false, featured: !!a.featured, sortOrder: a.sortOrder || 0,
      separateCheckout: a.separateCheckout ?? null, defSeparateCheckout: !!d.separateCheckout,
      banner: a.banner || '', thumbnail: a.thumbnail || '', defBanner: d.banner || '', defThumbnail: d.thumbnail || '', productCount: cnt[String(a.subStore)] || 0 };
  }).filter(Boolean).sort((a, b) => a.sortOrder - b.sortOrder);
  return { storeName: store.name, enabled: !!cfg.enabled, layout: cfg.layout || 'cards', ownerCanEditBanner: !!cfg.ownerCanEditBanner, ownerCanMoveProducts: cfg.ownerCanMoveProducts !== false, assignments };
}

const getStoreConfig = async (req, res) => {
  if (!isId(req.params.storeId)) return fail(res, 400, 'Invalid store');
  const cfg = await storeConfig(req.params.storeId); if (!cfg) return fail(res, 404, 'Store not found');
  res.json({ success: true, config: cfg });
};

const setStoreConfig = async (req, res) => {
  try {
    const { storeId } = req.params; if (!isId(storeId)) return fail(res, 400, 'Invalid store');
    const store = await ExpressStore.findById(storeId); if (!store) return fail(res, 404, 'Store not found');
    const b = req.body || {};
    const cur = store.subStores || {};
    const next = { enabled: cur.enabled, layout: cur.layout || 'cards', ownerCanEditBanner: cur.ownerCanEditBanner, ownerCanMoveProducts: cur.ownerCanMoveProducts, assignments: cur.assignments || [] };
    if (b.enabled !== undefined) next.enabled = !!b.enabled;
    if (['cards', 'banners', 'grid'].includes(b.layout)) next.layout = b.layout;
    if (b.ownerCanEditBanner !== undefined) next.ownerCanEditBanner = !!b.ownerCanEditBanner;
    if (b.ownerCanMoveProducts !== undefined) next.ownerCanMoveProducts = !!b.ownerCanMoveProducts;
    let dropped = [];
    if (Array.isArray(b.assignments)) {
      if (b.assignments.length > 30) return fail(res, 400, 'At most 30 sub-stores per store');
      const ids = [...new Set(b.assignments.map(a => String(a.subStore)).filter(isId))];
      const defDocs = await ExpressSubStore.find({ _id: { $in: ids } }).select('_id deliveryMode prebookMinDays prebookMaxDays').lean();
      const real = new Set(defDocs.map(d => String(d._id)));
      const defRule = new Map(defDocs.map(d => [String(d._id), { deliveryMode: d.deliveryMode || 'same_day', prebookMinDays: d.prebookMinDays || 1, prebookMaxDays: Math.max(d.prebookMinDays || 1, d.prebookMaxDays || 3) }]));
      const seen = new Set(); const list = [];
      const prevSep = new Map((cur.assignments || []).map(x => [String(x.subStore), x.separateCheckout]));
      const prevDel = new Map((cur.assignments || []).map(x => [String(x.subStore), { deliveryMode: x.deliveryMode || 'same_day', prebookMinDays: x.prebookMinDays || 1, prebookMaxDays: x.prebookMaxDays || 3 }]));
      b.assignments.forEach((a, i) => {
        const id = String(a.subStore); if (!real.has(id) || seen.has(id)) return; seen.add(id);
        list.push({ subStore: id, ...(prevDel.get(id) || defRule.get(id) || {}), separateCheckout: typeof a.separateCheckout === 'boolean' ? a.separateCheckout : (a.separateCheckout === null ? null : (prevSep.get(id) ?? null)), isVisible: a.isVisible !== false, featured: !!a.featured, sortOrder: Number.isFinite(Number(a.sortOrder)) ? Math.round(Number(a.sortOrder)) : i, banner: url(a.banner), thumbnail: url(a.thumbnail) });
      });
      dropped = (cur.assignments || []).map(a => String(a.subStore)).filter(id => !seen.has(id));
      next.assignments = list;
    }
    store.subStores = next; await store.save();
    // A sub-store removed from this store: its products here return to the main shop
    if (dropped.length) await ExpressStoreProduct.updateMany({ store: store._id, subStore: { $in: dropped } }, { $set: { subStore: null } });
    bust(store._id);
    res.json({ success: true, config: await storeConfig(storeId) });
  } catch (e) { console.error('[subStore.setStoreConfig]', e.message); fail(res, 500, 'Could not save the sub-store settings'); }
};

// Assign / move products (admin: any product of the store; owner: only if permitted — see below)
async function assignProducts(storeId, productIds, subStoreId) {
  const store = await ExpressStore.findById(storeId).select('subStores').lean();
  if (!store) return { status: 404, message: 'Store not found' };
  if (subStoreId) {
    if (!isId(subStoreId)) return { status: 400, message: 'Invalid sub-store' };
    if (!(store.subStores?.assignments || []).some(a => String(a.subStore) === String(subStoreId))) return { status: 403, message: 'That sub-store is not assigned to this store' };
  }
  const ids = (Array.isArray(productIds) ? productIds : []).filter(isId).slice(0, 500);
  if (!ids.length) return { status: 400, message: 'Pick at least one product' };
  const r = await ExpressStoreProduct.updateMany({ store: storeId, product: { $in: ids } }, { $set: { subStore: subStoreId || null } });
  bust(storeId);
  return { status: 200, moved: r.modifiedCount ?? r.nModified ?? ids.length };
}
const adminAssignProducts = async (req, res) => {
  const r = await assignProducts(req.params.storeId, req.body?.productIds, req.body?.subStoreId || null);
  if (r.status !== 200) return fail(res, r.status, r.message);
  res.json({ success: true, moved: r.moved });
};

// Products of one store with their sub-store (for the assignment pickers)
async function productRows(storeId) {
  const sps = await ExpressStoreProduct.find({ store: storeId }).select('product subStore')
    .populate({ path: 'product', select: 'name nameOverride category image koyambeduProduct isActive', populate: { path: 'koyambeduProduct', select: 'name category images', populate: { path: 'category', select: 'name' } } }).lean();
  return sps.filter(sp => sp.product && sp.product.isActive !== false).map(sp => {
    const p = sp.product, k = p.koyambeduProduct;
    return { productId: String(p._id), name: p.nameOverride || k?.name || p.name || 'Product', category: k ? (k.category?.name || '') : (p.category || ''),
      image: k ? (k.images?.find(i => i.isPrimary)?.url || k.images?.[0]?.url || null) : (p.image || null), subStore: sp.subStore ? String(sp.subStore) : null };
  }).sort((a, b) => a.name.localeCompare(b.name));
}
const adminProducts = async (req, res) => { if (!isId(req.params.storeId)) return fail(res, 400, 'Invalid store'); res.json({ success: true, products: await productRows(req.params.storeId) }); };
const ownerProducts = async (req, res) => res.json({ success: true, products: await productRows(req.manager.store) });

// ── Store owner ──────────────────────────────────────────────────────────
const ownerGet = async (req, res) => {
  const cfg = await storeConfig(req.manager.store); if (!cfg) return fail(res, 404, 'Store not found');
  res.json({ success: true, config: cfg });
};
const ownerAssignProducts = async (req, res) => {
  const store = await ExpressStore.findById(req.manager.store).select('subStores').lean();
  if (!store?.subStores?.enabled) return fail(res, 403, 'Sub-stores are not enabled for your store');
  if (store.subStores.ownerCanMoveProducts === false) return fail(res, 403, 'Moving products between sub-stores is managed by the admin');
  const r = await assignProducts(req.manager.store, req.body?.productIds, req.body?.subStoreId || null);
  if (r.status !== 200) return fail(res, r.status, r.message);
  res.json({ success: true, moved: r.moved });
};
// Owner changes the look of one of THEIR sub-stores (only if the admin allowed it)
const ownerBanner = async (req, res) => {
  const store = await ExpressStore.findById(req.manager.store);
  if (!store?.subStores?.enabled) return fail(res, 403, 'Sub-stores are not enabled for your store');
  if (!store.subStores.ownerCanEditBanner) return fail(res, 403, 'Banner changes are managed by the admin');
  const a = (store.subStores.assignments || []).find(x => String(x.subStore) === String(req.params.id));
  if (!a) return fail(res, 404, 'Sub-store not found in your store');
  if (req.body?.banner !== undefined) a.banner = url(req.body.banner);
  if (req.body?.thumbnail !== undefined) a.thumbnail = url(req.body.thumbnail);
  store.markModified('subStores'); await store.save(); bust(store._id);
  res.json({ success: true, config: await storeConfig(store._id) });
};

// ── Reporting: sales by sub-store (paid, not cancelled; declined lines excluded) ──
async function reportFor(q, opts) {
  const filter = buildOrderFilter(q, { ...opts, defaultPayment: 'paid' });
  filter.orderStatus = { $ne: 'cancelled' };
  const rows = await ExpressOrder.aggregate([
    { $match: filter }, { $unwind: '$items' }, { $match: { 'items.status': { $ne: 'declined' } } },
    { $group: { _id: { s: { $ifNull: ['$items.subStore', null] }, n: '$items.subStoreName' }, orders: { $addToSet: '$_id' }, units: { $sum: '$items.quantity' }, sales: { $sum: '$items.lineTotal' } } },
  ]);
  const out = rows.map(r => ({ subStore: r._id.s ? String(r._id.s) : null, name: r._id.s ? (r._id.n || 'Sub-store') : 'Main shop', orders: r.orders.length, units: Math.round(r.units * 100) / 100, sales: Math.round(r.sales * 100) / 100 }))
    .sort((a, b) => b.sales - a.sales);
  return { rows: out, totalSales: Math.round(out.reduce((s, r) => s + r.sales, 0) * 100) / 100 };
}
const adminReport = async (req, res) => { try { res.json({ success: true, ...(await reportFor(req.query, {})) }); } catch (e) { console.error('[subStore.report]', e.message); fail(res, 500, 'Failed to build the report'); } };
const ownerReport = async (req, res) => { try { res.json({ success: true, ...(await reportFor(req.query, { store: req.manager.store })) }); } catch (e) { console.error('[subStore.ownerReport]', e.message); fail(res, 500, 'Failed to build the report'); } };

// ── Customer-facing shape (added to the catalogue response; no extra request, same cache) ──
async function publicShape(store, productSubStoreIds) {
  const cfg = store.subStores || {};
  if (!cfg.enabled || !(cfg.assignments || []).length) return { enabled: false, items: [] };
  const defs = await ExpressSubStore.find({ _id: { $in: cfg.assignments.map(a => a.subStore) }, isActive: true }).lean();
  const count = {}; productSubStoreIds.forEach(id => { if (id) count[String(id)] = (count[String(id)] || 0) + 1; });
  const items = cfg.assignments.filter(a => a.isVisible !== false).map(a => {
    const d = defs.find(x => String(x._id) === String(a.subStore)); if (!d) return null;
    return { _id: String(d._id), slug: d.slug, name: d.name, description: d.description, emoji: d.emoji, accent: d.accent,
      banner: a.thumbnail || a.banner || d.thumbnail || d.banner || '', thumbnail: a.thumbnail || a.banner || d.thumbnail || d.banner || '',   // ONE image (older data may sit in either field)
      featured: !!a.featured, sortOrder: a.sortOrder || 0, productCount: count[String(d._id)] || 0, separateCheckout: (a.separateCheckout ?? d.separateCheckout) === true };
  }).filter(Boolean).filter(i => i.productCount > 0).sort((a, b) => (b.featured - a.featured) || (a.sortOrder - b.sortOrder));
  return { enabled: items.length > 0, layout: cfg.layout || 'cards', items };
}

module.exports = { adminProducts, ownerProducts, listDefs, createDef, updateDef, deleteDef, getStoreConfig, setStoreConfig, adminAssignProducts, ownerGet, ownerAssignProducts, ownerBanner, adminReport, ownerReport, publicShape, _cleanDef: cleanDef, _slugify: slugify };

// ── Move the old Fruit Baskets & Hampers catalogue into this Express store's sub-stores ──
const legacy = require('../services/expressLegacyImport');
module.exports.legacyPreview = async (req, res) => {
  try { if (!isId(req.params.storeId)) return fail(res, 400, 'Invalid store'); res.json({ success: true, ...(await legacy.preview(req.params.storeId)) }); }
  catch (e) { console.error('[subStore.legacyPreview]', e.message); fail(res, 500, 'Could not load the baskets'); }
};
module.exports.legacyImport = async (req, res) => {
  try {
    if (!isId(req.params.storeId)) return fail(res, 400, 'Invalid store');
    const out = await legacy.importProducts(req.params.storeId, req.body.picks, req.body);
    res.json({ success: true, ...out, config: await storeConfig(req.params.storeId) });
  } catch (e) { console.error('[subStore.legacyImport]', e.message); fail(res, e.status || 500, e.status ? e.message : 'Import failed'); }
};
