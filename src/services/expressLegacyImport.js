// ============================================
// One-time (re-runnable) move of the standalone "Fruit Baskets & Hampers" catalogue into Express sub-stores:
//   🧺 Fruit Baskets · 🎁 Gift Hampers  — products become ordinary Express products at the chosen store, sold through the
// normal Express cart / checkout / payment / delivery / invoice. The old vertical's data and orders are left untouched.
// Re-running skips products already imported. Baskets default to PRE-BOOK delivery (made to order); the owner can change it.
// ============================================
const FruitBasketProduct = require('../models/FruitBasketProduct');
const ExpressProduct = require('../models/ExpressProduct');
const ExpressStore = require('../models/ExpressStore');
const ExpressStoreProduct = require('../models/ExpressStoreProduct');
const ExpressOnlineListing = require('../models/ExpressOnlineListing');
const ExpressSubStore = require('../models/ExpressSubStore');

const TARGETS = {
  'fruit-baskets': { name: 'Fruit Baskets', emoji: '🧺', accent: '#16a34a', description: 'Fresh fruit baskets, made to order', askGiftMessage: true },
  'gift-hampers':  { name: 'Gift Hampers',  emoji: '🎁', accent: '#db2777', description: 'Gift hampers for every occasion', askGiftMessage: true },
};
const guessTarget = (p) => (/hamper|gift/i.test(`${p.name} ${p.slug || ''}`) ? 'gift-hampers' : 'fruit-baskets');

async function preview(storeId) {
  const [list, done] = await Promise.all([
    FruitBasketProduct.find({}).sort({ displayOrder: 1, name: 1 }).select('name slug price images isActive isAvailable occasion').lean(),
    ExpressProduct.find({ legacyFruitBasket: { $exists: true } }).select('legacyFruitBasket').lean(),
  ]);
  const imported = new Set(done.map(d => String(d.legacyFruitBasket)));
  const store = await ExpressStore.findById(storeId).select('name').lean();
  return { storeName: store?.name || '', products: list.map(p => ({ _id: String(p._id), name: p.name, price: p.price, image: p.images?.[0] || null, active: p.isActive !== false, occasion: p.occasion, suggested: guessTarget(p), imported: imported.has(String(p._id)) })) };
}

async function ensureDef(slug) {
  const t = TARGETS[slug];
  let d = await ExpressSubStore.findOne({ slug });
  if (!d) d = await ExpressSubStore.create({ slug, ...t, sortOrder: slug === 'fruit-baskets' ? 90 : 91 });
  return d;
}

async function importProducts(storeId, picks, opts = {}) {
  const store = await ExpressStore.findById(storeId);
  if (!store) throw Object.assign(new Error('Store not found'), { status: 404 });
  const valid = (picks || []).filter(p => p && TARGETS[p.target]);
  const defs = {}; for (const slug of new Set(valid.map(p => p.target))) defs[slug] = await ensureDef(slug);
  const mode = opts.deliveryMode === 'same_day' ? 'same_day' : 'prebook';
  const minD = Math.min(14, Math.max(1, Number(opts.prebookMinDays) || 1)), maxD = Math.min(30, Math.max(minD, Number(opts.prebookMaxDays) || 7));
  let created = 0, skipped = 0;
  for (const pick of valid) {
    const fb = await FruitBasketProduct.findById(pick.id).lean(); if (!fb) { skipped++; continue; }
    if (await ExpressProduct.exists({ legacyFruitBasket: fb._id })) { skipped++; continue; }
    const def = defs[pick.target];
    const inside = (fb.contents || []).map(c => `${c.item} — ${c.qty}`).join('\n');
    const prod = await ExpressProduct.create({
      name: fb.name, description: [fb.description, inside ? `What's inside:\n${inside}` : ''].filter(Boolean).join('\n\n'),
      image: fb.images?.[0] || null, category: TARGETS[pick.target].name, unit: 'piece', isWeightBased: false, minOrderQty: 1,
      procurementBaseCost: 0,    // cost not tracked in the old vertical — set it on the product to see margins
      isActive: fb.isActive !== false, ownerStore: null, legacyFruitBasket: fb._id,
    });
    await ExpressStoreProduct.create({ store: store._id, product: prod._id, subStore: def._id, isAvailable: fb.isActive !== false && fb.isAvailable !== false, stockQty: fb.stock == null ? 9999 : fb.stock, priceOverride: fb.price });
    await ExpressOnlineListing.create({ store: store._id, product: prod._id, isEnabled: fb.isActive !== false, price: fb.price, mrp: fb.compareAtPrice && fb.compareAtPrice > fb.price ? fb.compareAtPrice : null });
    created++;
  }
  // Switch the sub-store feature on for this store and assign the sub-stores (keeps existing settings and assignments)
  const cfg = store.subStores || {};
  const assignments = [...(cfg.assignments || [])];
  for (const [slug, d] of Object.entries(defs)) {
    if (!assignments.some(a => String(a.subStore) === String(d._id))) {
      assignments.push({ subStore: d._id, isVisible: true, deliveryMode: mode, prebookMinDays: minD, prebookMaxDays: maxD, sortOrder: assignments.length, separateCheckout: null });
    }
    if (!d.thumbnail) { const first = valid.find(p => p.target === slug); const fb = first && await FruitBasketProduct.findById(first.id).select('images').lean(); if (fb?.images?.[0]) { d.thumbnail = fb.images[0]; await d.save(); } }
  }
  store.subStores = { enabled: true, layout: cfg.layout || 'cards', ownerCanEditBanner: cfg.ownerCanEditBanner, ownerCanMoveProducts: cfg.ownerCanMoveProducts, assignments };
  await store.save();
  try { require('../controllers/expressCustomerController').clearCatalogueCache(store._id); } catch { /* best effort */ }
  return { created, skipped };
}

module.exports = { preview, importProducts, guessTarget, TARGETS };
