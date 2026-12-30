// Availability helpers shared by the catalogue, cart and checkout:
//   • categories the Super Admin switched OFF everywhere
//   • which "checkout group" each cart line belongs to ('main' or a sub-store that is checked out separately)
const ExpressCategory = require('../models/ExpressCategory');
const ExpressStore = require('../models/ExpressStore');
const ExpressStoreProduct = require('../models/ExpressStoreProduct');
const ExpressSubStore = require('../models/ExpressSubStore');

const lc = (s) => String(s || '').trim().toLowerCase();
const nameRx = (s) => new RegExp(`^${String(s || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');   // whole name, any letter case

async function globallyOffCategories() {
  const rows = await ExpressCategory.find({ store: null, isActive: false }).select('name').lean();
  return new Set(rows.map(r => lc(r.name)));
}

// Map(productId → { key, name }) — key is 'main' unless the product sits in a sub-store that checks out separately at this store.
// The main shop's own delivery rule (same_day | prebook | both + earliest/latest day)
function mainMeta(store) {
  const md = store?.mainDelivery || {};
  const mode = ['prebook', 'both'].includes(md.mode) ? md.mode : 'same_day';
  const minDays = Math.min(14, Math.max(1, Math.round(Number(md.minDays) || 1)));
  const maxDays = Math.min(30, Math.max(minDays, Math.round(Number(md.maxDays) || 3)));
  return { key: 'main', name: 'Main shop', mode, minDays, maxDays };
}

async function lineGroups(storeId, productIds, storeDoc) {
  const store = storeDoc && storeDoc.subStores !== undefined && storeDoc.mainDelivery !== undefined ? storeDoc : await ExpressStore.findById(storeId).select('subStores mainDelivery').lean();
  const mm = mainMeta(store);
  const out = new Map(); productIds.forEach(id => out.set(String(id), { ...mm }));
  const cfg = store?.subStores;
  if (!cfg?.enabled || !(cfg.assignments || []).length) return out;
  const sps = await ExpressStoreProduct.find({ store: storeId, product: { $in: productIds }, subStore: { $ne: null } }).select('product subStore').lean();
  if (!sps.length) return out;
  const defs = await ExpressSubStore.find({ _id: { $in: [...new Set(sps.map(s => String(s.subStore)))] } }).select('name isActive separateCheckout askGiftMessage').lean();
  for (const sp of sps) {
    const a = cfg.assignments.find(x => String(x.subStore) === String(sp.subStore));
    const d = defs.find(x => String(x._id) === String(sp.subStore));
    if (!a || !d) continue;
    const prebook = a.deliveryMode === 'prebook';   // a future-date-only promise can never share a checkout with same-day items
    const both = a.deliveryMode === 'both';          // customer may choose same-day OR a future date
    const meta = { gift: d.askGiftMessage === true, mode: prebook ? 'prebook' : both ? 'both' : 'same_day', minDays: a.prebookMinDays || 1, maxDays: Math.max(a.prebookMinDays || 1, a.prebookMaxDays || 3) };
    if (prebook || (a.separateCheckout ?? d.separateCheckout) === true) out.set(String(sp.product), { key: String(d._id), name: d.name, ...meta });
    else if (mm.mode !== 'same_day' && !both) out.set(String(sp.product), { key: 'sameday', name: 'Same-day items', ...meta });   // main shop is pre-order: same-day sub-store items must not be held back with it
    else if (both) out.set(String(sp.product), { key: 'main', name: 'Main shop', ...meta });   // stays with the main cart; it only widens the date choices when EVERYTHING in the group allows it
  }
  return out;
}

// One group's effective delivery promise: any same-day-only line forces same-day; if every line allows both → both;
// pre-book groups stay pre-book. minDays/maxDays are narrowed to what every line allows.
function groupMode(metas) {
  const list = metas.filter(Boolean);
  if (!list.length) return { mode: 'same_day' };
  if (list.some(m => m.mode === 'prebook')) { const m = list.find(x => x.mode === 'prebook'); return { mode: 'prebook', minDays: m.minDays, maxDays: m.maxDays }; }
  if (list.every(m => m.mode === 'both')) return { mode: 'both', minDays: Math.max(...list.map(m => m.minDays || 1)), maxDays: Math.min(...list.map(m => m.maxDays || 3)) };
  return { mode: 'same_day' };
}

const DEFAULT_REASONS = ['Closed today for a holiday', 'Fresh stock has not arrived today', 'Not available today due to weather', 'Quality check in progress', 'Temporarily unavailable — back soon'];
async function listReasons(activeOnly = true) {
  const R = require('../models/ExpressClosureReason');
  let rows = await R.find(activeOnly ? { isActive: true } : {}).sort({ sortOrder: 1, createdAt: 1 }).lean();
  if (!rows.length && !(await R.exists({}))) { await R.insertMany(DEFAULT_REASONS.map((text, i) => ({ text, sortOrder: i }))); rows = await R.find(activeOnly ? { isActive: true } : {}).sort({ sortOrder: 1, createdAt: 1 }).lean(); }
  return rows;
}
// Resolve a chosen reason id to its text (must be an active predefined one) — null if invalid
async function resolveReason(id) {
  if (!/^[a-f\d]{24}$/i.test(String(id || ''))) return null;
  const r = await require('../models/ExpressClosureReason').findOne({ _id: id, isActive: true }).lean();
  return r ? r.text : null;
}

// Map(productId → customer-facing message) for cart lines that can't be bought right now, with the owner's reason.
async function cartIssues(storeId, productIds, storeDoc) {
  const out = new Map(); if (!productIds.length) return out;
  const ExpressProduct = require('../models/ExpressProduct');
  const store = storeDoc && storeDoc.closures !== undefined ? storeDoc : await ExpressStore.findById(storeId).select('closures shopLayout.hiddenCategories subStores').lean();
  const [prods, sps, offCats] = await Promise.all([
    ExpressProduct.find({ _id: { $in: productIds } }).select('category isCombo koyambeduProduct').populate({ path: 'koyambeduProduct', select: 'category', populate: { path: 'category', select: 'name' } }).lean(),
    ExpressStoreProduct.find({ store: storeId, product: { $in: productIds } }).select('product subStore isAvailable stockQty').lean(),
    ExpressCategory.find({ store: null, isActive: false }).select('name offReason').lean(),
  ]);
  const closures = store?.closures || [];
  const closure = (kind, key) => closures.find(c => c.kind === kind && lc(c.key) === lc(key))?.reason;
  const hidden = new Set((store?.shopLayout?.hiddenCategories || []).map(lc));
  const offMap = new Map(offCats.map(c => [lc(c.name), c.offReason]));
  const spBy = new Map(sps.map(x => [String(x.product), x]));
  const subIds = [...new Set(sps.map(x => x.subStore).filter(Boolean).map(String))];
  const defs = subIds.length ? await ExpressSubStore.find({ _id: { $in: subIds } }).select('name isActive offReason').lean() : [];
  const assign = new Map((store?.subStores?.assignments || []).map(a => [String(a.subStore), a]));
  const why = (r) => r ? `: ${r}` : '';
  for (const p of prods) {
    const id = String(p._id), sp = spBy.get(id);
    const cat = p.isCombo ? 'Combos' : (p.category || p.koyambeduProduct?.category?.name || '');
    const cl = lc(cat);
    if (cl && offMap.has(cl)) { out.set(id, `${cat} is not available today${why(offMap.get(cl))}`); continue; }
    if (cl && hidden.has(cl)) { out.set(id, `${cat} is not available today${why(closure('category', cat))}`); continue; }
    if (sp?.subStore) {
      const d = defs.find(x => String(x._id) === String(sp.subStore)), a = assign.get(String(sp.subStore));
      if (d && d.isActive === false) { out.set(id, `${d.name} is not available today${why(d.offReason)}`); continue; }
      if (d && a && a.isVisible === false) { out.set(id, `${d.name} is not available today${why(closure('subStore', d._id))}`); continue; }
    }
    if (sp && (sp.isAvailable === false)) { out.set(id, 'This item is not available right now'); continue; }
  }
  return out;
}

// Switches are per store now. Anything still switched off for ALL stores is copied to every store it applied to (keeping the
// reason), then the all-stores flag is cleared — so nothing reappears by itself and each store can switch it back on.
// Runs at startup; safe to repeat: the shared flag is cleared only after every store has its own copy.
async function moveGlobalOffsToStores() {
  const [cats, subs] = await Promise.all([
    ExpressCategory.find({ store: null, isActive: false }).select('name offReason').lean(),
    ExpressSubStore.find({ isActive: false }).select('name offReason').lean(),
  ]);
  const closure = (kind, key, reason) => ({ kind, key, reason: reason || 'Temporarily unavailable — back soon', at: new Date(), by: 'Eptomart' });
  for (const c of cats) {
    // A store that already hides it keeps its own reason
    await ExpressStore.updateMany({ 'shopLayout.hiddenCategories': { $not: nameRx(c.name) } },
      { $push: { 'shopLayout.hiddenCategories': c.name, closures: closure('category', c.name, c.offReason) } });
    await ExpressCategory.updateOne({ _id: c._id }, { $set: { isActive: true, offReason: null } });
  }
  for (const d of subs) {
    await ExpressStore.updateMany({ 'subStores.assignments': { $elemMatch: { subStore: d._id, isVisible: { $ne: false } } } },
      { $set: { 'subStores.assignments.$[a].isVisible': false }, $push: { closures: closure('subStore', String(d._id), d.offReason) } },
      { arrayFilters: [{ 'a.subStore': d._id }] });
    await ExpressSubStore.updateOne({ _id: d._id }, { $set: { isActive: true, offReason: null } });
  }
  if (cats.length || subs.length) console.log(`[express] moved ${cats.length} category and ${subs.length} sub-store switch-offs to store level`);
  return { categories: cats.length, subStores: subs.length };
}

module.exports = { nameRx, moveGlobalOffsToStores, globallyOffCategories, lineGroups, mainMeta, groupMode, lc, listReasons, resolveReason, cartIssues };
