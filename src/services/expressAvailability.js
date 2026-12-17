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
async function lineGroups(storeId, productIds) {
  const out = new Map(); productIds.forEach(id => out.set(String(id), { key: 'main', name: 'Main shop', mode: 'same_day' }));
  const store = await ExpressStore.findById(storeId).select('subStores').lean();
  const cfg = store?.subStores;
  if (!cfg?.enabled || !(cfg.assignments || []).length) return out;
  const sps = await ExpressStoreProduct.find({ store: storeId, product: { $in: productIds }, subStore: { $ne: null } }).select('product subStore').lean();
  if (!sps.length) return out;
  const defs = await ExpressSubStore.find({ _id: { $in: [...new Set(sps.map(s => String(s.subStore)))] } }).select('name isActive separateCheckout askGiftMessage').lean();
  for (const sp of sps) {
    const a = cfg.assignments.find(x => String(x.subStore) === String(sp.subStore));
    const d = defs.find(x => String(x._id) === String(sp.subStore));
    if (!a || !d) continue;
    const prebook = a.deliveryMode === 'prebook';   // a different delivery promise can never share a checkout with same-day items
    if (prebook || (a.separateCheckout ?? d.separateCheckout) === true) {
      out.set(String(sp.product), { key: String(d._id), name: d.name, gift: d.askGiftMessage === true, mode: prebook ? 'prebook' : 'same_day', minDays: a.prebookMinDays || 1, maxDays: Math.max(a.prebookMinDays || 1, a.prebookMaxDays || 3) });
    }
  }
  return out;
}

module.exports = { globallyOffCategories, lineGroups, lc };
