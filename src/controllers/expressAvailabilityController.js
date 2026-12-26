// ============================================
// EXPRESS — on/off switches
//   Super Admin : category (all stores) · sub-store (all stores) + the sub-store's default "separate checkout" flag
//   Store admin : category · sub-store at THIS store + this store's own "separate checkout" choice
// A switch the Super Admin turned off can't be turned back on by a store (it shows as locked).
// ============================================
const ExpressCategory = require('../models/ExpressCategory');
const ExpressSubStore = require('../models/ExpressSubStore');
const ExpressStore = require('../models/ExpressStore');
const ExpressOnlineListing = require('../models/ExpressOnlineListing');
const { lc, listReasons, resolveReason, mainMeta } = require('../services/expressAvailability');

// Validate a main-shop delivery rule body → { mode, minDays, maxDays } or { error }
const cleanMain = (m) => {
  if (!['same_day', 'prebook', 'both'].includes(m.mode)) return { error: 'Choose same-day, pre-orders only or both' };
  const mn = Math.min(14, Math.max(1, Math.round(Number(m.minDays) || 1)));
  const mx = Math.min(30, Math.max(mn, Math.round(Number(m.maxDays) || 3)));
  return { v: { mode: m.mode, minDays: mn, maxDays: mx } };
};

const fail = (res, s, m) => res.status(s).json({ success: false, message: m });
const isId = (v) => /^[a-f\d]{24}$/i.test(String(v || ''));
const bustAll = () => { try { require('../utils/ttlCache').invalidate('express:cat:'); } catch { /* ignore */ } };
const bustStore = (id) => { try { require('../utils/ttlCache').invalidate(`express:cat:${id}`); } catch { /* ignore */ } };

// Category names currently sold (one store, or every store when storeId is null)
async function categoryNames(storeId) {
  const rows = await ExpressOnlineListing.find({ ...(storeId ? { store: storeId } : {}), isEnabled: true, price: { $ne: null } })
    .select('product koyambeduProduct')
    .populate({ path: 'product', select: 'category isCombo' })
    .populate({ path: 'koyambeduProduct', select: 'category', populate: { path: 'category', select: 'name' } }).lean();
  const set = new Set();
  for (const l of rows) {
    const p = l.product; if (!p) continue;
    const n = p.isCombo ? 'Combos' : (p.category || l.koyambeduProduct?.category?.name || '');
    if (n) set.add(String(n).trim());
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

// ── Super Admin ──
exports.adminGet = async (req, res) => {
  try {
    const [names, shared, subs] = await Promise.all([categoryNames(null), ExpressCategory.find({ store: null }).select('name isActive').lean(), ExpressSubStore.find({}).sort({ sortOrder: 1, name: 1 }).select('name emoji isActive separateCheckout').lean()]);
    const off = new Set(shared.filter(c => c.isActive === false).map(c => lc(c.name)));
    const all = [...new Set([...names, ...shared.map(c => c.name)])].sort((a, b) => a.localeCompare(b));
    const stores = await ExpressStore.find({ isArchived: { $ne: true } }).select('mainDelivery').lean();
    const metas = stores.map(mainMeta); const first = metas[0] || mainMeta(null);
    const mainDelivery = { ...first, mixed: metas.some(m => m.mode !== first.mode || m.minDays !== first.minDays || m.maxDays !== first.maxDays), stores: metas.length };
    res.json({ success: true, mainDelivery, categories: all.map(n => ({ name: n, isActive: !off.has(lc(n)) })), subStores: subs.map(s => ({ _id: s._id, name: s.name, emoji: s.emoji, isActive: s.isActive !== false, separateCheckout: !!s.separateCheckout })) });
  } catch (e) { console.error('[availability.adminGet]', e); fail(res, 500, 'Could not load switches'); }
};
exports.adminSet = async (req, res) => {
  try {
    const b = req.body || {};
    if (b.mainDelivery) {   // ONE switch for every store's main shop: same-day off → pre-orders only
      const { v, error } = cleanMain(b.mainDelivery); if (error) return fail(res, 400, error);
      await ExpressStore.updateMany({}, { $set: { mainDelivery: v } });
      bustAll();
      return exports.adminGet(req, res);
    }
    const turningOff = (b.category && b.category.isActive === false) || (b.subStore && b.subStore.isActive === false);
    const reason = turningOff ? await resolveReason(b.reason) : null;
    if (turningOff && !reason) return fail(res, 400, 'Please choose a reason for switching this off.');
    if (b.category && typeof b.category.name === 'string' && b.category.name.trim()) {
      await ExpressCategory.updateOne({ store: null, name: b.category.name.trim() }, { $set: { isActive: !!b.category.isActive, offReason: b.category.isActive ? null : reason }, $setOnInsert: { createdBy: 'availability' } }, { upsert: true, collation: { locale: 'en', strength: 2 } });
    } else if (b.subStore && isId(b.subStore.id)) {
      const set = {}; if (b.subStore.isActive !== undefined) { set.isActive = !!b.subStore.isActive; set.offReason = b.subStore.isActive ? null : reason; } if (b.subStore.separateCheckout !== undefined) set.separateCheckout = !!b.subStore.separateCheckout;
      if (!Object.keys(set).length) return fail(res, 400, 'Nothing to change');
      if (!(await ExpressSubStore.findByIdAndUpdate(b.subStore.id, { $set: set }))) return fail(res, 404, 'Sub-store not found');
    } else return fail(res, 400, 'Nothing to change');
    bustAll();
    return exports.adminGet(req, res);
  } catch (e) { console.error('[availability.adminSet]', e); fail(res, 500, 'Could not save'); }
};

// ── Store admin (owner, or Super Admin acting as the store) ──
async function ownerView(storeId) {
  const [store, names, shared] = await Promise.all([ExpressStore.findById(storeId).select('shopLayout.hiddenCategories subStores mainDelivery').lean(), categoryNames(storeId), ExpressCategory.find({ store: null, isActive: false }).select('name').lean()]);
  if (!store) return null;
  const off = new Set(shared.map(c => lc(c.name))), hidden = new Set((store.shopLayout?.hiddenCategories || []).map(lc));
  const cfg = store.subStores || {};
  const defs = cfg.enabled ? await ExpressSubStore.find({ _id: { $in: (cfg.assignments || []).map(a => a.subStore) } }).lean() : [];
  return {
    mainDelivery: mainMeta(store),
    categories: names.map(n => ({ name: n, globalOff: off.has(lc(n)), visible: !hidden.has(lc(n)) })),
    subStores: { enabled: !!cfg.enabled, items: (cfg.assignments || []).map(a => {
      const d = defs.find(x => String(x._id) === String(a.subStore)); if (!d) return null;
      return { _id: String(d._id), name: d.name, emoji: d.emoji, globalOff: d.isActive === false, visible: a.isVisible !== false,
        separateCheckout: (a.separateCheckout ?? d.separateCheckout) === true || a.deliveryMode === 'prebook', override: a.separateCheckout ?? null, defaultSeparate: !!d.separateCheckout,
        deliveryMode: a.deliveryMode || 'same_day', prebookMinDays: a.prebookMinDays || 1, prebookMaxDays: a.prebookMaxDays || 3 };
    }).filter(Boolean) },
  };
}
exports.ownerGet = async (req, res) => {
  try { const v = await ownerView(req.manager.store); if (!v) return fail(res, 404, 'Store not found'); res.json({ success: true, ...v }); }
  catch (e) { console.error('[availability.ownerGet]', e); fail(res, 500, 'Could not load switches'); }
};
exports.ownerSet = async (req, res) => {
  try {
    const storeId = req.manager.store, b = req.body || {};
    if (b.mainDelivery) {
      const { v, error } = cleanMain(b.mainDelivery); if (error) return fail(res, 400, error);
      await ExpressStore.updateOne({ _id: storeId }, { $set: { mainDelivery: v } });
      bustStore(storeId);
      return exports.ownerGet(req, res);
    }
    if (b.category && typeof b.category.name === 'string') {
      const name = b.category.name.trim();
      let reason = null;
      if (!b.category.visible) { reason = await resolveReason(b.reason); if (!reason) return fail(res, 400, 'Please choose a reason for switching this off.'); }
      if (b.category.visible && (await ExpressCategory.exists({ store: null, name, isActive: false }).catch(() => null))) return fail(res, 403, 'This category is switched off by Eptomart for all stores.');
      await ExpressStore.updateOne({ _id: storeId }, b.category.visible ? { $pull: { 'shopLayout.hiddenCategories': name, closures: { kind: 'category', key: name } } } : { $addToSet: { 'shopLayout.hiddenCategories': name } });
      if (!b.category.visible) { await ExpressStore.updateOne({ _id: storeId }, { $pull: { closures: { kind: 'category', key: name } } }); await ExpressStore.updateOne({ _id: storeId }, { $push: { closures: { kind: 'category', key: name, reason, at: new Date(), by: req.manager.name || '' } } }); }
    } else if (b.subStore && isId(b.subStore.id)) {
      const id = b.subStore.id, set = {}; let subReason = null;
      if (b.subStore.visible !== undefined) {
        if (b.subStore.visible && (await ExpressSubStore.exists({ _id: id, isActive: false }))) return fail(res, 403, 'This sub-store is switched off by Eptomart for all stores.');
        set['subStores.assignments.$[a].isVisible'] = !!b.subStore.visible;
        if (!b.subStore.visible) { subReason = await resolveReason(b.reason); if (!subReason) return fail(res, 400, 'Please choose a reason for switching this off.'); }
      }
      if (b.subStore.separateCheckout !== undefined) set['subStores.assignments.$[a].separateCheckout'] = b.subStore.separateCheckout === null ? null : !!b.subStore.separateCheckout;
      if (b.subStore.deliveryMode !== undefined) {
        if (!['same_day', 'prebook', 'both'].includes(b.subStore.deliveryMode)) return fail(res, 400, 'Choose same-day, pre-book or both');
        set['subStores.assignments.$[a].deliveryMode'] = b.subStore.deliveryMode;
      }
      if (b.subStore.prebookMinDays !== undefined || b.subStore.prebookMaxDays !== undefined) {
        const mn = Math.min(14, Math.max(1, Math.round(Number(b.subStore.prebookMinDays) || 1)));
        const mx = Math.min(30, Math.max(mn, Math.round(Number(b.subStore.prebookMaxDays) || mn)));
        set['subStores.assignments.$[a].prebookMinDays'] = mn; set['subStores.assignments.$[a].prebookMaxDays'] = mx;
      }
      if (!Object.keys(set).length) return fail(res, 400, 'Nothing to change');
      const r = await ExpressStore.updateOne({ _id: storeId, 'subStores.assignments.subStore': id }, { $set: set }, { arrayFilters: [{ 'a.subStore': id }] });
      if (!r.matchedCount && !r.n) return fail(res, 404, 'This sub-store is not set up for your store');
      if (b.subStore.visible !== undefined) {
        await ExpressStore.updateOne({ _id: storeId }, { $pull: { closures: { kind: 'subStore', key: String(id) } } });
        if (!b.subStore.visible) await ExpressStore.updateOne({ _id: storeId }, { $push: { closures: { kind: 'subStore', key: String(id), reason: subReason, at: new Date(), by: req.manager.name || '' } } });
      }
    } else return fail(res, 400, 'Nothing to change');
    bustStore(storeId);
    try { const { ExpressAuditLog } = { ExpressAuditLog: require('../models/ExpressAuditLog') }; await ExpressAuditLog.create({ actorType: 'store_manager', actorName: req.manager.name, action: 'owner.availability', store: storeId, meta: b }); } catch { /* never break */ }
    return exports.ownerGet(req, res);
  } catch (e) { console.error('[availability.ownerSet]', e); fail(res, 500, 'Could not save'); }
};

// ── Predefined reasons (Super Admin manages; owners only pick) ──
exports.reasonsList = async (req, res) => { try { res.json({ success: true, reasons: await listReasons(false) }); } catch (e) { fail(res, 500, 'Could not load reasons'); } };
exports.ownerReasons = async (req, res) => { try { res.json({ success: true, reasons: await listReasons(true) }); } catch (e) { fail(res, 500, 'Could not load reasons'); } };
exports.reasonSave = async (req, res) => {
  try {
    const R = require('../models/ExpressClosureReason'); const b = req.body || {};
    if (req.params.id) {
      const set = {}; if (typeof b.text === 'string' && b.text.trim()) set.text = b.text.trim().slice(0, 120); if (b.isActive !== undefined) set.isActive = !!b.isActive;
      if (!Object.keys(set).length) return fail(res, 400, 'Nothing to change');
      if (!(await R.findByIdAndUpdate(req.params.id, { $set: set }))) return fail(res, 404, 'Not found');
    } else {
      if (!String(b.text || '').trim()) return fail(res, 400, 'Enter the reason text');
      await listReasons(false); await R.create({ text: String(b.text).trim().slice(0, 120), sortOrder: 99 });
    }
    res.json({ success: true, reasons: await listReasons(false) });
  } catch (e) { console.error('[availability.reasonSave]', e); fail(res, 500, 'Could not save'); }
};
exports.reasonDelete = async (req, res) => {
  try { await require('../models/ExpressClosureReason').findByIdAndDelete(req.params.id); res.json({ success: true, reasons: await listReasons(false) }); }
  catch (e) { fail(res, 500, 'Could not delete'); }
};
