// Availability helpers shared by the catalogue, cart and checkout:
//   • categories the Super Admin switched OFF everywhere
//   • which "checkout group" each cart line belongs to ('main' or a sub-store that is checked out separately)
const ExpressCategory = require('../models/ExpressCategory');
const ExpressStore = require('../models/ExpressStore');
const ExpressStoreProduct = require('../models/ExpressStoreProduct');
const ExpressSubStore = require('../models/ExpressSubStore');

const lc = (s) => String(s || '').trim().toLowerCase();

async function globallyOffCategories() {
  const rows = await ExpressCategory.find({ store: null, isActive: false }).select('name').lean();
  return new Set(rows.map(r => lc(r.name)));
}

// Map(productId → { key, name }) — key is 'main' unless the product sits in a sub-store that checks out separately at this store.
async function lineGroups(storeId, productIds, storeDoc) {
  const out = new Map(); productIds.forEach(id => out.set(String(id), { key: 'main', name: 'Main shop', mode: 'same_day' }));
  const store = storeDoc && storeDoc.subStores !== undefined ? storeDoc : await ExpressStore.findById(storeId).select('subStores').lean();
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

module.exports = { globallyOffCategories, lineGroups, groupMode, lc };
