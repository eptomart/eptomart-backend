// ============================================
// EPTOMART EXPRESS — Store OWNER operations + Admin store-wise accounts
// A store's owner is its ExpressStoreManager account (assigned by mobile
// number from the admin panel). Everything here is hard-scoped to
// req.manager.store — a storeId from the client is NEVER trusted.
//
// Owner can: build the store's catalogue (inherit any Koyambedu Daily
// product "as it is", or create their own products), set selling price &
// stock, switch an item ON/OFF for ONLINE visibility (it always stays
// available for offline POS sales), manage POS staff, and see their own
// accounts / profit.
//
// Reuses the admin controller's battle-tested helpers (online listing,
// finance, P&L, expenses) by calling them with the store forced to the
// owner's — so numbers always match what super admin sees.
// ============================================
const ExpressStore         = require('../models/ExpressStore');
const ExpressProduct       = require('../models/ExpressProduct');
const ExpressStoreProduct  = require('../models/ExpressStoreProduct');
const ExpressOnlineListing = require('../models/ExpressOnlineListing');
const ExpressStockLog      = require('../models/ExpressStockLog');
const ExpressExpense       = require('../models/ExpressExpense');
const ExpressPOSUser       = require('../models/ExpressPOSUser');
const ExpressOrder         = require('../models/ExpressOrder');
const ExpressBill          = require('../models/ExpressBill');
const ExpressAuditLog      = require('../models/ExpressAuditLog');
const ExpressMarginConfig = require('../models/ExpressMarginConfig');
const admin = require('./expressAdminController');

const fail = (res, status, message) => res.status(status).json({ success: false, message });
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Invoke an admin controller function and capture its JSON instead of
// sending it, so owner/accounts endpoints share one source of truth.
function callAdmin(fn, { query = {}, params = {}, body = {}, user = null } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      json(payload) { resolve({ status: this.statusCode, body: payload }); },
    };
    Promise.resolve(fn({ query, params, body, user }, res)).catch((e) => resolve({ status: 500, body: { success: false, message: e.message } }));
  });
}
const send = (res, out) => res.status(out.status).json(out.body);

async function audit(req, action, meta = {}) {
  try { require('../utils/ttlCache').invalidate(`express:cat:${req.manager?.store}`); } catch { /* ignore */ }
  try { await ExpressAuditLog.create({ actorType: 'store_manager', actorName: req.manager.name, action, store: req.manager.store, meta }); } catch (_) { /* never break the request */ }
}

const { UNITS, isWeight: isWeightUnit } = require('../utils/expressUnits');

// ── Catalogue ────────────────────────────────────────────────────────────

// GET /owner/catalog — every Koyambedu product + the store's own products,
// annotated with this store's state: inStore, selling price, stock, online.
const listCatalog = async (req, res) => {
  try {
    const storeId = String(req.manager.store);
    const out = await callAdmin(admin.adminListOnlineCatalog, { params: { storeId } });
    if (!out.body?.success) { console.error('[expressOwner.listCatalog] admin catalogue failed:', out.status, out.body?.message); return send(res, out); }

    const sps = await ExpressStoreProduct.find({ store: storeId }).select('product subStore isAvailable manualOut stockQty priceOverride pluOverride approval costPrice marginMode marginValue autoRefillTo minQtyOverride maxQtyOverride').lean();
    const sysQty = Object.fromEntries((await ExpressProduct.find({ _id: { $in: sps.map(x => x.product) } }).select('minOrderQty maxOrderQty').lean()).map(x => [String(x._id), x]));
    const sysPlu = Object.fromEntries((await ExpressProduct.find({ _id: { $in: sps.map(x => x.product) } }).select('plu').lean()).map(x => [String(x._id), x.plu ?? null]));
    const spByProduct = Object.fromEntries(sps.map((s) => [String(s.product), s]));
    const own = await ExpressProduct.find({ ownerStore: storeId }).select('_id').lean();
    const ownIds = new Set(own.map((p) => String(p._id)));

    // A88-connected store: live A88 stock + landing cost per product
    const a88 = require('../services/a88Service');
    const linked = await a88.linkedPartyForStore(storeId);
    const snaps = linked ? await a88.snapshotsForProducts((out.body.items || []).map(i => i.koyambeduProductId).filter(Boolean)) : new Map();

    const items = (out.body.items || []).map((it) => {
      const sp = it.productId ? spByProduct[String(it.productId)] : null;
      const snap = linked && it.koyambeduProductId ? (snaps.get(String(it.koyambeduProductId)) || { available: 0, landing: null, provisional: false }) : null;
      return {
        ...it,
        offlinePrice: sp?.priceOverride ?? null,
        onlinePrice: it.price ?? null,
        isOnline: !!it.isEnabled,
        sellOffline: sp ? sp.isAvailable : false,
        costPrice: sp?.costPrice ?? null,
        marginMode: sp?.marginMode || 'percent',
        marginValue: sp?.marginValue ?? null,
        autoRefillTo: sp?.autoRefillTo ?? null,
        a88: linked ? { linked: true, available: snap?.available || 0, landing: snap?.landing ?? null, provisional: !!snap?.provisional, notStocked: !it.koyambeduProductId } : { linked: false },
        inStore: !!sp,
        subStore: sp?.subStore ? String(sp.subStore) : null,
        isAvailable: sp ? sp.isAvailable : false,
        sellingPrice: sp?.priceOverride ?? null,
        plu: sp ? (sp.pluOverride ?? sysPlu[String(sp.product)] ?? null) : null,
        systemPlu: sp ? (sysPlu[String(sp.product)] ?? null) : null,
        pluIsCustom: !!(sp && sp.pluOverride != null),
        minQty: sp ? ExpressStoreProduct.effectiveMin(sp, sysQty[String(sp.product)]) : null,
        maxQty: sp ? ExpressStoreProduct.effectiveMax(sp, sysQty[String(sp.product)]) : null,
        minQtyCustom: !!(sp && sp.minQtyOverride != null),
        maxQtyCustom: !!(sp && sp.maxQtyOverride != null),
        stockQty: sp ? sp.stockQty : 0,
        manualOut: !!sp?.manualOut,
        approvalStatus: sp ? (sp.approval?.status || 'approved') : null,
        approvalNote: sp?.approval?.note || null,
        isOwn: !!(it.productId && ownIds.has(String(it.productId))),
      };
    });
    const alwaysInStock = await require('../services/expressStoreMode').isAlwaysInStock(storeId);
    res.json({ success: true, store: out.body.store, a88Linked: !!linked, alwaysInStock, items });
  } catch (err) {
    console.error('[expressOwner.listCatalog]', err);
    fail(res, 500, `Failed to load catalogue: ${err.message}`);
  }
};

// POST /owner/items — add / update one item at MY store.
// body: { koyambeduProductId | expressProductId, price, mrp, isOnline, isAvailable,
//         addStock, note, procurementBaseCost (own products only) }
const saveItem = async (req, res) => {
  try {
    const storeId = String(req.manager.store);
    const { koyambeduProductId, expressProductId, price, mrp, isOnline, addStock, note } = req.body;
    // Counter and online can be priced separately; `price` still sets both (older clients).
    const offlinePriceIn = req.body.offlinePrice !== undefined ? req.body.offlinePrice : price;
    const onlinePriceIn = req.body.onlinePrice !== undefined ? req.body.onlinePrice : (req.body.offlinePrice !== undefined ? undefined : price);
    // sellOffline = sold at the counter/POS (same flag as isAvailable)
    // online-only stores have no counter selling: the "available" flag stays on so customers can always order
    const onlineOnlyStore = await require('../services/expressStoreMode').isAlwaysInStock(storeId);
    const isAvailable = onlineOnlyStore ? true : (req.body.sellOffline !== undefined ? req.body.sellOffline : req.body.isAvailable);
    if (!koyambeduProductId && !expressProductId) return fail(res, 400, 'Choose a product');

    let product;
    if (koyambeduProductId) {
      product = await admin.resolveExpressProduct(koyambeduProductId); // inherit "as it is"
      if (!product) return fail(res, 404, 'Product not found');
    } else {
      product = await ExpressProduct.findOne({ _id: expressProductId, koyambeduProduct: { $exists: false }, isActive: true });
      if (!product) return fail(res, 404, 'Product not found');
      if (product.ownerStore && String(product.ownerStore) !== storeId) return fail(res, 403, 'Not your product');
    }

    // Cost of a shared product is company-wide — only an owner's OWN
    // product cost can be edited here.
    if (req.body.procurementBaseCost !== undefined && req.body.procurementBaseCost !== '' &&
        product.ownerStore && String(product.ownerStore) === storeId) {
      const c = Number(req.body.procurementBaseCost);
      if (Number.isFinite(c) && c >= 0) { product.procurementBaseCost = c; await product.save(); }
    }

    const given = (v) => v !== undefined && v !== null && v !== '';
    const priceGiven = given(offlinePriceIn);
    const onlineGiven = given(onlinePriceIn);
    for (const [v, label] of [[offlinePriceIn, 'counter price'], [onlinePriceIn, 'online price'], [req.body.costPrice, 'cost'], [req.body.marginValue, 'margin'], [req.body.autoRefillTo, 'refill level']]) {
      if (given(v) && (!Number.isFinite(Number(v)) || Number(v) < 0)) return fail(res, 400, `Enter a valid ${label}`);
    }

    const set = {};
    if (priceGiven) set.priceOverride = Math.round(Number(offlinePriceIn));
    if (given(req.body.costPrice)) set.costPrice = Number(req.body.costPrice);
    if (req.body.marginMode === 'percent' || req.body.marginMode === 'rupees') set.marginMode = req.body.marginMode;
    if (given(req.body.marginValue)) set.marginValue = Number(req.body.marginValue);
    if (req.body.autoRefillTo !== undefined) set.autoRefillTo = given(req.body.autoRefillTo) ? Number(req.body.autoRefillTo) : 0;
    if (isAvailable !== undefined) set.isAvailable = !!isAvailable;
    // Optional sub-store for this item (only a sub-store the admin assigned to this store; moving an item that is
    // already in another sub-store needs the admin's "owner can move products" permission)
    if (req.body.subStoreId !== undefined) {
      const st = await ExpressStore.findById(storeId).select('subStores').lean();
      const want = req.body.subStoreId || null;
      if (want && (!st?.subStores?.enabled || !(st.subStores.assignments || []).some(a => String(a.subStore) === String(want)))) return fail(res, 403, 'That sub-store is not available for your store');
      const cur = await ExpressStoreProduct.findOne({ store: storeId, product: product._id }).select('subStore').lean();
      if (cur && String(cur.subStore || '') !== String(want || '') && cur.subStore && st?.subStores?.ownerCanMoveProducts === false) return fail(res, 403, 'Moving products between sub-stores is managed by the admin');
      set.subStore = want;
    }
    // New items start as 'pending' super-admin approval (kill-switch: Settings →
    // productApprovalRequired). Existing rows keep whatever status they have.
    const cfg = await ExpressMarginConfig.findOne({ key: 'default' }).select('productApprovalRequired').lean();
    const needsApproval = cfg ? cfg.productApprovalRequired !== false : true;
    // Dotted paths (NOT an `approval: {…}` object): with setDefaultsOnInsert,
    // Mongoose also inserts defaults for approval.decidedAt/note/…, and a
    // whole-object $setOnInsert would collide with them → Mongo path-conflict error.
    const upd = { $setOnInsert: { store: storeId, product: product._id, stockQty: 0, ...(isAvailable === undefined ? { isAvailable: true } : {}),
      ...(needsApproval && !req.manager.isAdmin ? { 'approval.status': 'pending', 'approval.requestedAt': new Date() } : {}) } };
    if (Object.keys(set).length) upd.$set = set;
    let sp = await ExpressStoreProduct.findOneAndUpdate(
      { store: storeId, product: product._id }, upd, { new: true, upsert: true, setDefaultsOnInsert: true }
    );

    const add = Number(addStock);
    if (add > 0 && product.koyambeduProduct && await require('../services/a88Service').linkedPartyForStore(storeId)) {
      return fail(res, 400, 'This store is connected to A88 — use "Get from A88" to add stock to Koyambedu items');
    }
    if (addStock !== undefined && addStock !== '' && Number.isFinite(add) && add > 0) {
      const prev = sp.stockQty || 0;
      sp = await ExpressStoreProduct.findOneAndUpdate({ _id: sp._id }, { $inc: { stockQty: add } }, { new: true });
      await ExpressStockLog.create({
        store: storeId, product: product._id, type: 'addition', qty: add,
        previousQty: prev, newQty: sp.stockQty, reason: note || 'Added by store owner',
        actorType: 'store_manager', actorName: req.manager.name, acknowledged: true,
        acknowledgedBy: req.manager.isAdmin ? undefined : req.manager._id, acknowledgedByName: req.manager.name, acknowledgedAt: new Date(),
      });
    }

    // Online visibility. Selling price is the single price for online + offline:
    // if the item is already online and the price changed, keep the listing in sync.
    const ref = koyambeduProductId ? { koyambeduProductId } : { expressProductId: product._id };
    const existingListing = await ExpressOnlineListing.findOne({ store: storeId, product: product._id }).lean();
    // Selling price is ONE price for online + offline. Always hand the
    // listing helper the effective price so it never falls back to its
    // default markup and overwrites the owner's price.
    const effPrice = onlineGiven ? onlinePriceIn : (existingListing?.price ?? sp.priceOverride ?? undefined);
    if (isOnline !== undefined) {
      await admin.upsertOnlineListing(storeId, ref, { isEnabled: !!isOnline, price: effPrice, mrp }, null);
    } else if (existingListing && (onlineGiven || mrp !== undefined)) {
      await admin.upsertOnlineListing(storeId, ref, { isEnabled: existingListing.isEnabled, price: effPrice, mrp }, null);
    }

    await audit(req, 'owner.save-item', { productId: product._id, price: priceGiven ? Number(offlinePriceIn) : undefined, onlinePrice: onlineGiven ? Number(onlinePriceIn) : undefined, isOnline, addStock: add || undefined });
    sp = await ExpressStoreProduct.findById(sp._id).lean();
    res.json({ success: true, storeProduct: sp });
  } catch (err) {
    console.error('[expressOwner.saveItem]', err);
    fail(res, 500, err.message || 'Failed to save item');
  }
};

// POST /owner/upload-image — multipart `image`; returns the hosted URL to
// send as `image` when creating / editing an own product.
const uploadImage = async (req, res) => {
  const url = req.file?.path || req.file?.secure_url;
  if (!url) return fail(res, 400, 'Choose an image (JPG, PNG or WebP, up to 5 MB)');
  res.json({ success: true, url });
};

// DELETE /owner/products/:productId — permanently delete a product THIS store created (never a shared one).
// Removes it from this store's shelf, online listing and any carts; past orders keep their own snapshot of the name/price.
const deleteOwnProduct = async (req, res) => {
  try {
    const storeId = String(req.manager.store);
    const product = await ExpressProduct.findOne({ _id: req.params.productId, ownerStore: storeId, koyambeduProduct: { $exists: false } });
    if (!product) return fail(res, 404, 'Product not found (you can only delete products you created)');
    await ExpressOnlineListing.deleteMany({ product: product._id });
    await ExpressStoreProduct.deleteMany({ product: product._id });
    try { await require('../models/ExpressCart').updateMany({ 'items.product': product._id }, { $pull: { items: { product: product._id } } }); } catch { /* carts are best-effort */ }
    await ExpressProduct.deleteOne({ _id: product._id });
    try { require('../utils/ttlCache').invalidate(`express:cat:${storeId}`); } catch { /* ignore */ }
    await audit(req, 'owner.delete-product', { productId: product._id, name: product.name });
    res.json({ success: true });
  } catch (err) { console.error('[expressOwner.deleteOwnProduct]', err); fail(res, 500, 'Failed to delete product'); }
};

// POST /owner/items/bulk-delete { productIds: [] } — delete many at once.
// Products THIS store created are deleted for good; shared (Koyambedu / company) products are only removed from this store.
const bulkDelete = async (req, res) => {
  try {
    const storeId = String(req.manager.store);
    const ids = [...new Set((Array.isArray(req.body?.productIds) ? req.body.productIds : []).map(String))].slice(0, 500);
    if (!ids.length) return fail(res, 400, 'Select at least one product');
    const ExpressCart = require('../models/ExpressCart');
    const own = new Set((await ExpressProduct.find({ _id: { $in: ids }, ownerStore: storeId, koyambeduProduct: { $exists: false } }).select('_id').lean()).map(p => String(p._id)));
    let deleted = 0, removed = 0;
    for (const id of ids) {
      if (own.has(id)) {
        await ExpressOnlineListing.deleteMany({ product: id });
        await ExpressStoreProduct.deleteMany({ product: id, store: storeId });
        await ExpressCart.updateMany({ 'items.product': id }, { $pull: { items: { product: id } } }).catch(() => {});
        await ExpressProduct.deleteOne({ _id: id, ownerStore: storeId });
        deleted++;
      } else {
        const sp = await ExpressStoreProduct.findOne({ store: storeId, product: id });
        if (!sp) continue;
        await ExpressOnlineListing.updateMany({ store: storeId, product: id }, { $set: { isEnabled: false } });
        await ExpressStoreProduct.deleteOne({ _id: sp._id });
        removed++;
      }
    }
    try { require('../utils/ttlCache').invalidate(`express:cat:${storeId}`); } catch { /* ignore */ }
    await audit(req, 'owner.bulk-delete', { deleted, removed });
    res.json({ success: true, deleted, removed });
  } catch (err) { console.error('[expressOwner.bulkDelete]', err); fail(res, 500, 'Failed to delete the selected products'); }
};

// DELETE /owner/items/:productId — take an item out of MY store (hides it
// online and removes it from the store's catalogue). Shared products stay
// untouched for every other store; stock history is kept in the logs.
const removeItem = async (req, res) => {
  try {
    const storeId = String(req.manager.store);
    const sp = await ExpressStoreProduct.findOne({ store: storeId, product: req.params.productId });
    if (!sp) return fail(res, 404, 'This item is not in your store');
    await ExpressOnlineListing.updateMany({ store: storeId, product: req.params.productId }, { $set: { isEnabled: false } });
    await ExpressStoreProduct.deleteOne({ _id: sp._id });
    await audit(req, 'owner.remove-item', { productId: req.params.productId, stockQty: sp.stockQty });
    res.json({ success: true });
  } catch (err) {
    console.error('[expressOwner.removeItem]', err);
    fail(res, 500, 'Failed to remove item');
  }
};

// Tamil + Tanglish names for an English product name (AI, best-effort; returns what it could fill).
async function aiNames(name, category) {
  const row = { name: String(name).trim(), category: category || '' };
  try { await require('../services/expressBulkUploadService').fillNamesWithAI([row], require('../utils/claudeApi').callClaude, 1); } catch (_) { /* best-effort */ }
  return { nameTamil: row.nameTamil || '', nameTanglish: row.nameTanglish || '' };
}
const clean = (v) => String(v || '').trim().slice(0, 80);

// POST /owner/products/translate-name { name, category? } → { nameTamil, nameTanglish }
const translateName = async (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) return fail(res, 400, 'Enter the product name first');
  const r = await aiNames(name.slice(0, 120), String(req.body?.category || '').slice(0, 60));
  if (!r.nameTamil && !r.nameTanglish) return fail(res, 502, 'Could not get the Tamil name right now — type it yourself or try again.');
  res.json({ success: true, ...r });
};

// POST /owner/products — create the owner's OWN product (private to this store).
const createOwnProduct = async (req, res) => {
  try {
    const storeId = String(req.manager.store);
    const { name, description, unit, category, image, procurementBaseCost, minOrderQty, maxOrderQty } = req.body;
    if (!name || !String(name).trim()) return fail(res, 400, 'Product name is required');
    const gstBad = validGstFields(req.body); if (gstBad) return fail(res, 400, gstBad);
    if (procurementBaseCost == null || procurementBaseCost === '' || !Number.isFinite(Number(procurementBaseCost)) || Number(procurementBaseCost) < 0) {
      return fail(res, 400, 'Enter your cost price per unit');
    }
    const u = UNITS.includes(unit) ? unit : 'kg';
    const escaped = String(name).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const dup = await ExpressProduct.findOne({ koyambeduProduct: { $exists: false }, ownerStore: storeId, name: new RegExp(`^${escaped}$`, 'i') }).select('_id').lean();
    if (dup) return res.status(409).json({ success: false, duplicate: true, message: `You already have a product named "${String(name).trim()}" — use it instead of creating another.`,
      matches: [{ source: 'own', expressProductId: dup._id, name: String(name).trim() }] });

    // Suggest an existing product instead of creating a duplicate: an active
    // Koyambedu Daily product or a company-wide Express product with the same
    // name. The owner can still insist with { force: true }.
    if (!req.body.force) {
      const KoyambeduProduct = require('../models/KoyambeduProduct');
      const [kb, shared] = await Promise.all([
        KoyambeduProduct.find({ isActive: true, name: new RegExp(`^${escaped}$`, 'i') }).select('name unit').limit(3).lean(),
        ExpressProduct.find({ koyambeduProduct: { $exists: false }, isActive: true, ownerStore: null, name: new RegExp(`^${escaped}$`, 'i') }).select('name unit').limit(3).lean(),
      ]);
      const matches = [
        ...kb.map((p) => ({ source: 'koyambedu', koyambeduProductId: p._id, name: p.name, unit: p.unit })),
        ...shared.map((p) => ({ source: 'native', expressProductId: p._id, name: p.name, unit: p.unit })),
      ];
      if (matches.length) {
        return res.status(409).json({ success: false, duplicate: true, matches,
          message: `"${matches[0].name}" already exists in the Eptomart catalogue — add that one to your store instead of creating a new product.` });
      }
    }

    const doc = {
      name: String(name).trim(), nameTamil: clean(req.body.nameTamil), nameTanglish: clean(req.body.nameTanglish), description: description || '', unit: u,
      category: (await ensureCategory(storeId, category)) || null, image: image || null,
      isWeightBased: ['kg', 'gram'].includes(u),
      procurementBaseCost: Number(procurementBaseCost), ownerStore: storeId,
    };
    if (req.body.gstRate !== undefined && req.body.gstRate !== '' && req.body.gstRate !== null) doc.gstRate = Number(req.body.gstRate);
    if (req.body.hsnCode) doc.hsnCode = String(req.body.hsnCode).trim();
    if (minOrderQty !== undefined && minOrderQty !== '' && Number(minOrderQty) > 0) doc.minOrderQty = Number(minOrderQty);
    if (maxOrderQty !== undefined && maxOrderQty !== '' && Number(maxOrderQty) > 0) doc.maxOrderQty = Number(maxOrderQty);
    if (!doc.nameTamil || !doc.nameTanglish) { const a = await aiNames(doc.name, category); doc.nameTamil = doc.nameTamil || a.nameTamil; doc.nameTanglish = doc.nameTanglish || a.nameTanglish; }   // auto-fill whatever was left blank
    const product = await ExpressProduct.create(doc);
    await audit(req, 'owner.create-product', { productId: product._id, name: product.name });
    res.status(201).json({ success: true, product });
  } catch (err) {
    console.error('[expressOwner.createOwnProduct]', err);
    fail(res, 500, 'Failed to create product');
  }
};

// "Shared" products share only their DETAILS (name, photo, description, category). Price, unit, stock and name edits belong to each
// store. The first time a store edits a shared product, it gets its own private copy (details copied) and its stock row,
// online listing, counter code and carts move to the copy — other stores are never affected.
async function forkSharedProduct(storeId, product) {
  const ExpressOnlineListingM = require('../models/ExpressOnlineListing');
  let base = { name: product.name, nameTamil: product.nameTamil || '', nameTanglish: product.nameTanglish || '', description: product.description || '',
    category: product.category || null, image: product.image || null };
  if (product.koyambeduProduct) {   // Koyambedu-linked: copy the display details from the Koyambedu product
    const kb = await require('../models/KoyambeduProduct').findById(product.koyambeduProduct).populate({ path: 'category', select: 'name' }).lean();
    if (kb) {
      const imgs = kb.images || [];
      base = { name: kb.name, nameTamil: kb.nameTamil || '', nameTanglish: '', description: kb.description || '',
        category: kb.category?.name || null, image: imgs.find(i => i.isPrimary)?.url || imgs[0]?.url || null };
    }
  }
  const copy = await ExpressProduct.create({
    ...base, unit: product.unit, isWeightBased: product.isWeightBased,
    procurementBaseCost: product.procurementBaseCost, gstRate: product.gstRate, hsnCode: product.hsnCode, hsnAuto: product.hsnAuto,
    minOrderQty: product.minOrderQty, maxOrderQty: product.maxOrderQty, ownerStore: storeId,
  });
  const sp = await ExpressStoreProduct.findOne({ store: storeId, product: product._id }).select('pluOverride').lean();
  const $set = { product: copy._id };
  if (sp && sp.pluOverride == null && product.plu) $set.pluOverride = product.plu;   // keep the counter code the store already used
  try { await ExpressStoreProduct.updateOne({ store: storeId, product: product._id }, { $set }); }
  catch (_) { delete $set.pluOverride; await ExpressStoreProduct.updateOne({ store: storeId, product: product._id }, { $set }); }
  await ExpressOnlineListingM.updateOne({ store: storeId, product: product._id }, { $set: { product: copy._id } });
  try { await require('../models/ExpressCart').updateMany({ store: storeId }, { $pull: { items: { product: product._id } } }); } catch (_) { /* carts are disposable */ }
  return copy;
}

// PATCH /owner/products/:productId — edit name / unit / details.
// Every store is independent: the store's own product is edited directly; a shared product (company-wide or Koyambedu-linked)
// is first copied for this store, so owner AND admin (acting as the store) only ever change THIS store.
const updateOwnProduct = async (req, res) => {
  try {
    const storeId = String(req.manager.store);
    let product = await ExpressProduct.findById(req.params.productId);
    if (!product) return fail(res, 404, 'Product not found');
    const own = !!product.ownerStore && String(product.ownerStore) === storeId;
    let forked = false;
    if (!own) {
      if (product.ownerStore || product.isCombo) return fail(res, 403, 'You can only edit products you created or items in your store');
      const inStore = await ExpressStoreProduct.findOne({ store: storeId, product: product._id }).select('_id').lean();
      if (!inStore) return fail(res, 403, 'Add this item to your store first');
      if (product.koyambeduProduct && await require('../services/a88Service').linkedPartyForStore(storeId)) {
        return fail(res, 409, 'This store is connected to A88 — Koyambedu items stay linked to A88, so they cannot be renamed or re-united here');
      }
      product = await forkSharedProduct(storeId, product); forked = true;
    }
    const b = req.body;
    if (b.name != null && String(b.name).trim()) product.name = String(b.name).trim().slice(0, 120);
    if (b.nameTamil !== undefined) product.nameTamil = clean(b.nameTamil);
    if (b.nameTanglish !== undefined) product.nameTanglish = clean(b.nameTanglish);
    if (b.description != null) product.description = b.description;
    if (b.category != null) product.category = (await ensureCategory(storeId, b.category)) || null;
    if (b.image != null) product.image = b.image || null;
    if (b.unit && UNITS.includes(b.unit)) { product.unit = b.unit; product.isWeightBased = isWeightUnit(b.unit); }
    if (b.procurementBaseCost !== undefined && b.procurementBaseCost !== '' && Number(b.procurementBaseCost) >= 0) product.procurementBaseCost = Number(b.procurementBaseCost);
    if (b.isActive != null) product.isActive = !!b.isActive;
    const gstBad = validGstFields(b); if (gstBad) return fail(res, 400, gstBad);
    if (b.gstRate !== undefined) product.gstRate = (b.gstRate === '' || b.gstRate === null) ? null : Number(b.gstRate);
    if (b.hsnCode !== undefined) product.hsnCode = b.hsnCode ? String(b.hsnCode).trim() : null;
    await product.save();
    try { require('../utils/ttlCache').invalidate(`express:cat:${storeId}`); } catch { /* ignore */ }
    await audit(req, 'owner.update-product', { productId: product._id, forked, name: product.name, unit: product.unit });
    res.json({ success: true, product, forked });
  } catch (err) {
    console.error('[expressOwner.updateOwnProduct]', err);
    fail(res, 500, 'Failed to update product');
  }
};


// POST /owner/products/generate-description — AI product description for the owner's New product form / product card.
// Same writer as the admin generator; text only (nothing is saved). If the owner already typed something it is used as notes.
// Light per-store limit so the AI can't be hammered: 40 / hour.
const _aiCalls = new Map();
const generateDescription = async (req, res) => {
  const key = String(req.manager.store); const now = Date.now();
  const recent = (_aiCalls.get(key) || []).filter(t => now - t < 3600_000);
  if (recent.length >= 40) return fail(res, 429, 'You have used the description writer a lot this hour — please try again a little later.');
  recent.push(now); _aiCalls.set(key, recent);
  const b = req.body || {};
  req.body = { name: String(b.name || '').slice(0, 120), category: String(b.category || '').slice(0, 60), unit: String(b.unit || '').slice(0, 20),
    shortNote: String(b.notes || '').slice(0, 300) };
  return admin.generateProductDescription(req, res);
};

// GET/PATCH /owner/shop-layout — how this store's shop looks to customers (owner, or admin acting as the store).
const LAYOUT_VIEWS = ['grid', 'list']; const LAYOUT_CATS = ['chips', 'sections', 'tiles'];
const layoutOf = (st) => ({ view: st?.shopLayout?.view || 'grid', columns: st?.shopLayout?.columns || 2, categoryStyle: st?.shopLayout?.categoryStyle || 'chips',
  homeStyle: st?.shopLayout?.homeStyle || 'classic', animations: st?.shopLayout?.animations !== false,
  categoryOrder: st?.shopLayout?.categoryOrder || [], hiddenCategories: st?.shopLayout?.hiddenCategories || [] });
const getShopLayout = async (req, res) => {
  try {
    const st = await ExpressStore.findById(req.manager.store).select('shopLayout').lean();
    if (!st) return fail(res, 404, 'Store not found');
    res.json({ success: true, layout: layoutOf(st) });
  } catch (err) { console.error('[expressOwner.getShopLayout]', err); fail(res, 500, 'Failed to load layout'); }
};
const setShopLayout = async (req, res) => {
  try {
    const b = req.body || {}; const set = {};
    if (b.view !== undefined) { if (!LAYOUT_VIEWS.includes(b.view)) return fail(res, 400, 'Choose grid or list'); set['shopLayout.view'] = b.view; }
    if (b.columns !== undefined) { if (![2, 3].includes(Number(b.columns))) return fail(res, 400, 'Columns must be 2 or 3'); set['shopLayout.columns'] = Number(b.columns); }
    if (b.categoryStyle !== undefined) { if (!LAYOUT_CATS.includes(b.categoryStyle)) return fail(res, 400, 'Choose chips, sections or tiles'); set['shopLayout.categoryStyle'] = b.categoryStyle; }
    if (b.homeStyle !== undefined) { if (!['classic', 'app'].includes(b.homeStyle)) return fail(res, 400, 'Choose a home style'); set['shopLayout.homeStyle'] = b.homeStyle; }
    if (b.animations !== undefined) set['shopLayout.animations'] = !!b.animations;
    const names = (v) => [...new Set((Array.isArray(v) ? v : []).map(x => String(x).trim()).filter(Boolean))].slice(0, 100);
    if (b.categoryOrder !== undefined) set['shopLayout.categoryOrder'] = names(b.categoryOrder);
    if (b.hiddenCategories !== undefined) set['shopLayout.hiddenCategories'] = names(b.hiddenCategories);
    if (!Object.keys(set).length) return fail(res, 400, 'Nothing to change');
    const st = await ExpressStore.findByIdAndUpdate(req.manager.store, { $set: set }, { new: true }).select('shopLayout').lean();
    if (!st) return fail(res, 404, 'Store not found');
    try { require('../utils/ttlCache').invalidate(`express:cat:${req.manager.store}`); } catch { /* ignore */ }
    await audit(req, 'owner.shop-layout', set);
    res.json({ success: true, layout: layoutOf(st) });
  } catch (err) { console.error('[expressOwner.setShopLayout]', err); fail(res, 500, 'Failed to save layout'); }
};

// ── Koyambedu price review (Koyambedu Express store only) ───────────────────────────────────────────────
// The Koyambedu Express store sells Koyambedu items online-only. Whenever the Koyambedu Daily price of an item changes (or was never
// reviewed), the owner is notified in the Prices tab to review the Express price against it.
const DAILY_UNIT = { kg: 'kg', g: 'gram', piece: 'piece', bunch: 'bunch', dozen: 'dozen', litre: 'litre', string: 'string', pack: 'pack', leaf: 'leaf', box: 'box', bag: 'bag', crate: 'crate' };
async function buildPriceReview(storeId) {
  // The Koyambedu Express store = online-only/always-in-stock store, or a store named/coded Koyambedu
  let isKoyStore = await require('../services/expressStoreMode').isAlwaysInStock(storeId);
  if (!isKoyStore) { const st = await ExpressStore.findById(storeId).select('name code').lean(); isKoyStore = /koyambedu/i.test(`${st?.name || ''} ${st?.code || ''}`); }
  if (!isKoyStore) return { enabled: false, count: 0, items: [] };
  const KoyambeduProduct = require('../models/KoyambeduProduct');
  const sps = await ExpressStoreProduct.find({ store: storeId }).select('product reviewedDailyPrice').lean();
  const prods = await ExpressProduct.find({ _id: { $in: sps.map(s => s.product) }, koyambeduProduct: { $exists: true, $ne: null } }).select('name unit koyambeduProduct').populate({ path: 'koyambeduProduct', select: 'name nameTamil currentPrice priceUpdatedAt unit' }).lean();
  const listings = await ExpressOnlineListing.find({ store: storeId, product: { $in: prods.map(p => p._id) } }).select('product price').lean();
  const lp = Object.fromEntries(listings.map(l => [String(l.product), l.price]));
  const spBy = Object.fromEntries(sps.map(s => [String(s.product), s]));
  const items = [];
  for (const p of prods) {
    const kb = p.koyambeduProduct; if (!kb || !Number.isFinite(Number(kb.currentPrice))) continue;
    if (DAILY_UNIT[kb.unit] !== p.unit) continue;          // different selling unit → not comparable
    const daily = Math.round(Number(kb.currentPrice) * 100) / 100;
    const express = lp[String(p._id)] ?? null;
    const reviewed = spBy[String(p._id)]?.reviewedDailyPrice;
    const changed = reviewed == null ? (express == null || Math.round(express) !== Math.round(daily)) : Math.abs(reviewed - daily) >= 0.01;
    items.push({ productId: p._id, name: p.name || kb.name, nameTamil: kb.nameTamil || '', unit: p.unit, dailyPrice: daily, expressPrice: express,
      diff: express == null ? null : Math.round((express - daily) * 100) / 100, pct: express == null || !daily ? null : Math.round(((express - daily) / daily) * 1000) / 10,
      belowDaily: express != null && express < daily, dailyUpdatedAt: kb.priceUpdatedAt || null, needsReview: changed });
  }
  items.sort((a, b) => (b.needsReview - a.needsReview) || String(a.name).localeCompare(String(b.name)));
  return { enabled: true, count: items.filter(i => i.needsReview).length, items };
}
// GET /owner/price-review
const getPriceReview = async (req, res) => {
  try { res.json({ success: true, ...(await buildPriceReview(String(req.manager.store))) }); }
  catch (err) { console.error('[expressOwner.getPriceReview]', err); fail(res, 500, 'Failed to load price review'); }
};
// POST /owner/price-review/ack { productIds?: [], all?: true } — "I've reviewed these against Koyambedu Daily" (clears the notification until the Daily price changes again)
const ackPriceReview = async (req, res) => {
  try {
    const storeId = String(req.manager.store);
    const pr = await buildPriceReview(storeId);
    if (!pr.enabled) return fail(res, 400, 'Only the Koyambedu Express store has price review');
    const want = req.body?.all ? null : new Set((req.body?.productIds || []).map(String));
    let n = 0;
    for (const i of pr.items) { if (want && !want.has(String(i.productId))) continue; await ExpressStoreProduct.updateOne({ store: storeId, product: i.productId }, { $set: { reviewedDailyPrice: i.dailyPrice } }); n++; }
    res.json({ success: true, acknowledged: n });
  } catch (err) { console.error('[expressOwner.ackPriceReview]', err); fail(res, 500, 'Failed to save'); }
};

// ── Categories ───────────────────────────────────────────────────────────
// Every store has its OWN categories — nothing is shared between stores. Legacy shared (store: null) categories are
// copied into each store the first time it opens its list, and after that each copy is edited independently.
const ExpressCategory = require('../models/ExpressCategory');
const nameRx = (n) => new RegExp(`^${String(n).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
const visibleCats = (storeId) => ExpressCategory.find({ isActive: true, store: storeId }).sort({ sortOrder: 1, name: 1 }).lean();
// Copy any legacy shared category this store doesn't have yet (a separate copy, not a link).
async function adoptSharedCategories(storeId) {
  const shared = await ExpressCategory.find({ isActive: true, store: null }).lean();
  if (!shared.length) return;
  const own = new Set((await ExpressCategory.find({ store: storeId }).select('name').lean()).map(c => c.name.toLowerCase()));
  for (const c of shared) { if (own.has(c.name.toLowerCase())) continue; try { await ExpressCategory.create({ name: c.name, store: storeId, sortOrder: c.sortOrder || 0, createdBy: 'copied from shared' }); } catch { /* duplicate */ } }
}

// Make sure a category name used on a product exists (creates it as this store's category when new).
async function ensureCategory(storeId, name) {
  const n = String(name || '').trim();
  if (!n) return null;
  const hit = await ExpressCategory.findOne({ name: nameRx(n), store: storeId }).lean();
  if (hit) return hit.name;
  try { const c = await ExpressCategory.create({ name: n, store: storeId }); return c.name; }
  catch (e) { if (e.code === 11000) return n; throw e; }
}

// GET /owner/categories
const listCategories = async (req, res) => {
  try {
    const storeId = String(req.manager.store);
    await adoptSharedCategories(storeId);
    let cats = await visibleCats(storeId);
    // Backfill: categories already typed on this store's own products become real categories
    const used = (await ExpressProduct.distinct('category', { ownerStore: storeId, category: { $nin: [null, ''] } })).filter(n => !cats.some(c => c.name.toLowerCase() === String(n).toLowerCase()));
    if (used.length) { for (const n of used) { try { await ExpressCategory.create({ name: String(n).trim(), store: storeId }); } catch { /* duplicate */ } } cats = await visibleCats(storeId); }
    const counts = await ExpressProduct.aggregate([{ $match: { category: { $in: cats.map(c => c.name) }, isActive: { $ne: false }, $or: [{ ownerStore: null }, { ownerStore: new (require('mongoose').Types.ObjectId)(storeId) }] } }, { $group: { _id: '$category', n: { $sum: 1 } } }]);
    const by = Object.fromEntries(counts.map(c => [c._id, c.n]));
    res.json({ success: true, isAdmin: !!req.manager.isAdmin, categories: cats.map(c => ({ _id: c._id, name: c.name, image: c.image || null, shared: false, editable: true, productCount: by[c.name] || 0 })) });
  } catch (err) { console.error('[expressOwner.listCategories]', err); fail(res, 500, 'Failed to load categories'); }
};

// POST /owner/categories { name, shared? } — shared (all stores) is admin-only
const createCategory = async (req, res) => {
  try {
    const storeId = String(req.manager.store);
    const name = String(req.body?.name || '').trim();
    if (!name) return fail(res, 400, 'Enter a category name');
    if (name.length > 60) return fail(res, 400, 'Category name is too long');
    const dup = await ExpressCategory.findOne({ name: nameRx(name), store: storeId }).lean();
    if (dup) return fail(res, 409, `"${dup.name}" already exists`);
    const cat = await ExpressCategory.create({ name, store: storeId, createdBy: req.manager.name });
    // Admin "add to every store": each store gets its OWN separate copy (never linked)
    let copies = 0;
    if (req.body?.shared && req.manager.isAdmin) {
      const ExpressStore = require('../models/ExpressStore');
      const stores = await ExpressStore.find({ isArchived: { $ne: true }, _id: { $ne: storeId } }).select('_id').lean();
      for (const st of stores) { try { await ExpressCategory.create({ name, store: st._id, createdBy: `${req.manager.name} (copy)` }); copies++; } catch { /* store already has it */ } }
    }
    await audit(req, 'owner.category-create', { name, copies });
    res.status(201).json({ success: true, copies, category: { _id: cat._id, name: cat.name, shared: false, editable: true, productCount: 0 } });
  } catch (err) {
    if (err.code === 11000) return fail(res, 409, 'That category already exists');
    console.error('[expressOwner.createCategory]', err); fail(res, 500, 'Failed to create category');
  }
};

// PATCH /owner/categories/:id { name } — rename; products using it follow
const renameCategory = async (req, res) => {
  try {
    const storeId = String(req.manager.store);
    const cat = await ExpressCategory.findById(req.params.id);
    if (!cat || String(cat.store) !== storeId) return fail(res, 404, 'Category not found');
    if (req.body?.image !== undefined) cat.image = req.body.image ? String(req.body.image).slice(0, 500) : null;   // photo change / remove
    const hasName = req.body?.name !== undefined;
    const name = hasName ? String(req.body.name || '').trim() : cat.name;
    if (!name) return fail(res, 400, 'Enter a category name');
    const old = cat.name;
    if (name !== old) {
      const dup = await ExpressCategory.findOne({ _id: { $ne: cat._id }, name: nameRx(name), store: cat.store }).lean();
      if (dup) return fail(res, 409, `"${dup.name}" already exists`);
      cat.name = name;
    }
    await cat.save();
    if (name !== old) {
      const scope = { ownerStore: cat.store };   // only THIS store's own products follow the rename
      await ExpressProduct.updateMany({ koyambeduProduct: { $exists: false }, category: old, ...scope }, { $set: { category: name } });
    }
    try { require('../utils/ttlCache').invalidate(`express:cat:${storeId}`); } catch { /* ignore */ }
    res.json({ success: true, category: { _id: cat._id, name, image: cat.image || null } });
  } catch (err) {
    if (err.code === 11000) return fail(res, 409, 'That category already exists');
    console.error('[expressOwner.renameCategory]', err); fail(res, 500, 'Failed to rename category');
  }
};

// POST /owner/categories/photo { name, image } — set this store's photo for ANY category shown in its shop,
// including ones that come from Koyambedu items (creates the store's own category row if needed).
const setCategoryPhoto = async (req, res) => {
  try {
    const storeId = String(req.manager.store);
    const name = String(req.body?.name || '').trim().slice(0, 60);
    if (!name) return fail(res, 400, 'Category name missing');
    const image = req.body?.image ? String(req.body.image).slice(0, 500) : null;
    let cat = await ExpressCategory.findOne({ name: nameRx(name), store: storeId });
    if (!cat) cat = new ExpressCategory({ name, store: storeId, createdBy: req.manager.name });
    cat.image = image; await cat.save();
    res.json({ success: true, category: { _id: cat._id, name: cat.name, image: cat.image } });
  } catch (err) { console.error('[expressOwner.setCategoryPhoto]', err); fail(res, 500, 'Failed to save the photo'); }
};

// DELETE /owner/categories/:id — only when no product uses it
const deleteCategory = async (req, res) => {
  try {
    const storeId = String(req.manager.store);
    const cat = await ExpressCategory.findById(req.params.id);
    if (!cat || String(cat.store) !== storeId) return fail(res, 404, 'Category not found');
    const used = await ExpressProduct.countDocuments({ koyambeduProduct: { $exists: false }, category: cat.name, ownerStore: cat.store, isActive: { $ne: false } });
    if (used) return fail(res, 409, `${used} product${used > 1 ? 's use' : ' uses'} "${cat.name}" — move ${used > 1 ? 'them' : 'it'} to another category first`);
    await ExpressCategory.deleteOne({ _id: cat._id });
    res.json({ success: true });
  } catch (err) { console.error('[expressOwner.deleteCategory]', err); fail(res, 500, 'Failed to delete category'); }
};

// ── POS staff for my store ───────────────────────────────────────────────

const listMyPOSUsers = async (req, res) => {
  try {
    const posUsers = await ExpressPOSUser.find({ store: req.manager.store }).select('-pin').sort({ createdAt: -1 }).lean();
    res.json({ success: true, posUsers });
  } catch (err) { fail(res, 500, 'Failed to load POS staff'); }
};

const createMyPOSUser = async (req, res) => {
  try {
    const { name, pin } = req.body;
    const phone = String(req.body.phone || '').replace(/\D/g, '').slice(-10);
    if (!name || !pin || phone.length !== 10) return fail(res, 400, 'Name, 10-digit mobile and PIN are required');
    if (String(pin).length < 4) return fail(res, 400, 'PIN must be at least 4 digits');
    const posUser = await ExpressPOSUser.create({ name, username: phone, phone, pin, store: req.manager.store });
    await audit(req, 'owner.pos-create', { posName: name });
    const safe = posUser.toObject(); delete safe.pin;
    res.status(201).json({ success: true, posUser: safe });
  } catch (err) {
    if (err.code === 11000) return fail(res, 409, 'A POS user with this mobile number already exists');
    console.error('[expressOwner.createMyPOSUser]', err);
    fail(res, 500, 'Failed to create POS user');
  }
};

const updateMyPOSUser = async (req, res) => {
  try {
    const posUser = await ExpressPOSUser.findOne({ _id: req.params.posUserId, store: req.manager.store });
    if (!posUser) return fail(res, 404, 'POS user not found');
    if (req.body.name != null) posUser.name = req.body.name;
    if (req.body.isActive != null) posUser.isActive = !!req.body.isActive;
    if (req.body.pin) {
      if (String(req.body.pin).length < 4) return fail(res, 400, 'PIN must be at least 4 digits');
      posUser.pin = req.body.pin;
    }
    await posUser.save();
    const safe = posUser.toObject(); delete safe.pin;
    res.json({ success: true, posUser: safe });
  } catch (err) { fail(res, 500, 'Failed to update POS user'); }
};

// ── Accounts (owner's own store) ─────────────────────────────────────────

// GET /owner/accounts?from&to — finance summary + bill-wise online P&L
const myAccounts = async (req, res) => {
  try {
    const storeId = String(req.manager.store);
    const { from, to } = req.query;
    const [fin, pnl] = await Promise.all([
      callAdmin(admin.getFinanceDashboard, { query: { storeId, from, to } }),
      callAdmin(admin.adminOrdersPnL, { query: { storeId, from, to } }),
    ]);
    res.json({ success: true, finance: fin.body?.finance || null, onlineTotals: pnl.body?.totals || null, bills: (pnl.body?.bills || []).slice(0, 100) });
  } catch (err) {
    console.error('[expressOwner.myAccounts]', err);
    fail(res, 500, 'Failed to load accounts');
  }
};

const myExpenses = async (req, res) => {
  try {
    const out = await callAdmin(admin.listExpenses, { query: { storeId: String(req.manager.store), from: req.query.from, to: req.query.to } });
    send(res, out);
  } catch (err) { fail(res, 500, 'Failed to load expenses'); }
};

const addMyExpense = async (req, res) => {
  try {
    const out = await callAdmin(admin.createExpense, {
      body: { ...req.body, storeId: String(req.manager.store) },
      user: { name: `${req.manager.name} (owner)` },
    });
    send(res, out);
  } catch (err) { fail(res, 500, 'Failed to record expense'); }
};

const deleteMyExpense = async (req, res) => {
  try {
    const exp = await ExpressExpense.findOne({ _id: req.params.expenseId, store: req.manager.store });
    if (!exp) return fail(res, 404, 'Expense not found');
    await exp.deleteOne();
    res.json({ success: true });
  } catch (err) { fail(res, 500, 'Failed to delete expense'); }
};

// GET /owner/overview — headline revenue numbers for the dashboard header
const overview = async (req, res) => {
  try {
    const store = req.manager.store;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const monthStart = new Date(today); monthStart.setDate(1);
    const sum = async (Model, match, field) => {
      // online orders: net of refunds for declined items
      const expr = field === 'pricing.total' ? { $subtract: ['$pricing.total', { $ifNull: ['$pricing.refundedAmount', 0] }] } : `$${field}`;
      const a = await Model.aggregate([{ $match: match }, { $group: { _id: null, t: { $sum: expr }, n: { $sum: 1 } } }]);
      return { total: a[0]?.t || 0, count: a[0]?.n || 0 };
    };
    const oBase = { store, paymentStatus: 'paid', isDemoOrder: { $ne: true } };
    const [oToday, oMonth, bToday, bMonth, itemsInStore, onlineItems, pendingApproval, rejectedApproval, outOfStock] = await Promise.all([
      sum(ExpressOrder, { ...oBase, createdAt: { $gte: today } }, 'pricing.total'),
      sum(ExpressOrder, { ...oBase, createdAt: { $gte: monthStart } }, 'pricing.total'),
      sum(ExpressBill, { store, status: 'completed', completedAt: { $gte: today } }, 'total'),
      sum(ExpressBill, { store, status: 'completed', completedAt: { $gte: monthStart } }, 'total'),
      ExpressStoreProduct.countDocuments({ store }),
      ExpressOnlineListing.countDocuments({ store, isEnabled: true }),
      ExpressStoreProduct.countDocuments({ store, 'approval.status': 'pending' }),
      ExpressStoreProduct.countDocuments({ store, 'approval.status': 'rejected' }),
      ExpressStoreProduct.countDocuments({ store, stockQty: { $lte: 0 } }),
    ]);
    res.json({
      success: true,
      overview: {
        todayOnline: r2(oToday.total), todayOffline: r2(bToday.total), todayTotal: r2(oToday.total + bToday.total),
        monthOnline: r2(oMonth.total), monthOffline: r2(bMonth.total), monthTotal: r2(oMonth.total + bMonth.total),
        todayOnlineOrders: oToday.count, todayBills: bToday.count, itemsInStore, onlineItems, pendingApproval, rejectedApproval, outOfStock,
      },
    });
  } catch (err) {
    console.error('[expressOwner.overview]', err);
    fail(res, 500, 'Failed to load overview');
  }
};

// ── ADMIN: accounts of every store + store-wise online profit ────────────
// GET /express/admin/accounts/stores?from&to
const adminStoreAccounts = async (req, res) => {
  try {
    const { from, to } = req.query;
    const stores = await ExpressStore.find({ isArchived: { $ne: true } }).select('name code isActive storeManager').populate('storeManager', 'name phone').lean();
    const rows = await Promise.all(stores.map(async (s) => {
      const storeId = String(s._id);
      const [fin, pnl] = await Promise.all([
        callAdmin(admin.getFinanceDashboard, { query: { storeId, from, to } }),
        callAdmin(admin.adminOrdersPnL, { query: { storeId, from, to } }),
      ]);
      const f = fin.body?.finance || {};
      const p = pnl.body?.totals || {};
      return {
        storeId, name: s.name, code: s.code, isActive: s.isActive,
        owner: s.storeManager ? { name: s.storeManager.name, phone: s.storeManager.phone } : null,
        onlineRevenue: f.onlineRevenue || 0, onlineOrders: f.onlineOrderCount || 0,
        // Online profit = per-bill P&L (revenue − procurement − transport − packing − gateway fee)
        onlineProfit: p.profit || 0, onlinePendingCharges: p.pendingChargesCount || 0,
        posRevenue: f.posRevenue || 0, posBills: f.posBillCount || 0,
        revenue: f.revenue || 0, cogs: f.cogs || 0, lossValue: f.lossValue || 0,
        expenses: f.otherExpenses || 0, netProfit: f.netProfit || 0,
      };
    }));
    const keys = ['onlineRevenue', 'onlineOrders', 'onlineProfit', 'posRevenue', 'posBills', 'revenue', 'cogs', 'lossValue', 'expenses', 'netProfit'];
    const totals = Object.fromEntries(keys.map((k) => [k, r2(rows.reduce((t, r) => t + (r[k] || 0), 0))]));
    rows.sort((a, b) => b.netProfit - a.netProfit);
    res.json({ success: true, rows, totals });
  } catch (err) {
    console.error('[expressOwner.adminStoreAccounts]', err);
    fail(res, 500, 'Failed to load store accounts');
  }
};

// GET /api/express/manager/owner-access (normal Eptomart login) — tells the
// Profile page whether to show the "Manage Store" option.
const ownerAccess = async (req, res) => {
  try {
    const m = await require('../models/ExpressStoreManager').findOne({ user: req.user._id, isActive: true }).populate('store', 'name code').lean();
    res.json({ success: true, isOwner: !!m, role: m ? (m.role || 'owner') : null, store: m?.store ? { _id: m.store._id, name: m.store.name } : null });
  } catch (err) {
    res.json({ success: true, isOwner: false, store: null });
  }
};


// ── Team: manager / accountant profiles for MY store (owner only) ────────
// Each is a normal Eptomart account (matched by mobile) given a store role:
//   manager    → fulfils & closes orders, toggles product availability, stock
//   accountant → sees accounts / expenses and orders (read-only)
const ExpressStoreManager = require('../models/ExpressStoreManager');
const User = require('../models/User');
const crypto = require('crypto');
const STAFF_ROLES = ['manager', 'accountant'];

const listTeam = async (req, res) => {
  try {
    const team = await ExpressStoreManager.find({ store: req.manager.store, role: { $in: STAFF_ROLES } })
      .select('-password').sort({ createdAt: -1 }).lean();
    res.json({ success: true, team });
  } catch (err) { fail(res, 500, 'Failed to load team'); }
};

const addTeamMember = async (req, res) => {
  try {
    const { name, role } = req.body;
    const phone = String(req.body.phone || '').replace(/\D/g, '').slice(-10);
    if (!name || !String(name).trim()) return fail(res, 400, 'Name is required');
    if (!/^[6-9]\d{9}$/.test(phone)) return fail(res, 400, 'Enter a valid 10-digit mobile number');
    if (!STAFF_ROLES.includes(role)) return fail(res, 400, 'Role must be manager or accountant');
    const clash = await ExpressStoreManager.findOne({ phone }).populate('store', 'name').lean();
    if (clash) {
      const same = String(clash.store?._id || clash.store) === String(req.manager.store);
      return fail(res, 409, same ? 'This mobile is already on your team' : `This mobile already works for "${clash.store?.name || 'another store'}"`);
    }
    let u = await User.findOne({ phone });
    if (!u) u = await User.create({ name: String(name).trim(), phone, role: 'user' });
    const member = await ExpressStoreManager.create({
      name: String(name).trim(), phone, role, store: req.manager.store, user: u._id,
      password: crypto.randomBytes(8).toString('hex'), // unused — they sign in with the normal Eptomart login
    });
    await audit(req, 'owner.team-add', { phone, role });
    const safe = member.toObject(); delete safe.password;
    res.status(201).json({ success: true, member: safe });
  } catch (err) {
    if (err.code === 11000) return fail(res, 409, 'This mobile number is already in use');
    console.error('[expressOwner.addTeamMember]', err);
    fail(res, 500, 'Failed to add team member');
  }
};

const updateTeamMember = async (req, res) => {
  try {
    const m = await ExpressStoreManager.findOne({ _id: req.params.memberId, store: req.manager.store, role: { $in: STAFF_ROLES } });
    if (!m) return fail(res, 404, 'Team member not found');
    if (req.body.name) m.name = String(req.body.name).trim();
    if (req.body.role) {
      if (!STAFF_ROLES.includes(req.body.role)) return fail(res, 400, 'Role must be manager or accountant');
      m.role = req.body.role;
    }
    if (req.body.isActive != null) m.isActive = !!req.body.isActive;
    await m.save();
    const safe = m.toObject(); delete safe.password;
    res.json({ success: true, member: safe });
  } catch (err) { fail(res, 500, 'Failed to update team member'); }
};

const removeTeamMember = async (req, res) => {
  try {
    const m = await ExpressStoreManager.findOneAndDelete({ _id: req.params.memberId, store: req.manager.store, role: { $in: STAFF_ROLES } });
    if (!m) return fail(res, 404, 'Team member not found');
    await audit(req, 'owner.team-remove', { phone: m.phone, role: m.role });
    res.json({ success: true });
  } catch (err) { fail(res, 500, 'Failed to remove team member'); }
};

// ── WhatsApp alert numbers for MY store ──────────────────────────────────
const getAlerts = async (req, res) => {
  try {
    const store = await ExpressStore.findById(req.manager.store).select('notifyPhones').lean();
    res.json({ success: true, phones: store?.notifyPhones || [] });
  } catch (err) { fail(res, 500, 'Failed to load alert numbers'); }
};

const setAlerts = async (req, res) => {
  try {
    const raw = Array.isArray(req.body.phones) ? req.body.phones : [];
    const phones = [...new Set(raw.map(p => String(p).replace(/\D/g, '').slice(-10)).filter(Boolean))];
    if (phones.some(p => !/^[6-9]\d{9}$/.test(p))) return fail(res, 400, 'Every number must be a valid 10-digit mobile');
    if (phones.length > 5) return fail(res, 400, 'You can add up to 5 numbers');
    await ExpressStore.updateOne({ _id: req.manager.store }, { $set: { notifyPhones: phones } });
    await audit(req, 'owner.alerts-set', { count: phones.length });
    res.json({ success: true, phones });
  } catch (err) { fail(res, 500, 'Failed to save alert numbers'); }
};


// ── Owner: delivery & store settings (slots, fees, hold, online shop) ────
// Thin wrappers over the admin handlers, forced to the caller's own store.
const getStoreSettings = async (req, res) => {
  try {
    const store = await ExpressStore.findById(req.manager.store).lean();
    if (!store) return fail(res, 404, 'Store not found');
    res.json({ success: true, store });
  } catch (err) { fail(res, 500, 'Failed to load store settings'); }
};
const viaAdmin = (fn) => async (req, res) => {
  try {
    const out = await callAdmin(fn, { params: { storeId: String(req.manager.store) }, body: req.body || {}, user: { name: `${req.manager.name} (store)` } });
    send(res, out);
  } catch (err) { fail(res, 500, 'Failed to update store'); }
};
const updateMyDeliverySlots = viaAdmin(admin.updateDeliverySlots);
const updateMyDeliveryFee   = viaAdmin(admin.updateDeliveryFeeConfig);
const toggleMyPause         = viaAdmin(admin.togglePauseStore);
const toggleMyOnlineShop    = viaAdmin(admin.toggleOnlineShop);

// ── ADMIN: approve store items before they go live online ────────────────
// GET /express/admin/approvals?status=pending|rejected|approved&storeId=
const adminListApprovals = async (req, res) => {
  try {
    const status = ['pending', 'rejected', 'approved'].includes(req.query.status) ? req.query.status : 'pending';
    const filter = status === 'approved'
      ? { $or: [{ 'approval.status': 'approved' }, { 'approval.status': { $exists: false } }, { 'approval.status': null }], 'approval.decidedAt': { $ne: null } }
      : { 'approval.status': status };
    if (req.query.storeId) filter.store = req.query.storeId;
    const rows = await ExpressStoreProduct.find(filter)
      .populate('store', 'name code')
      .populate({ path: 'product', populate: { path: 'koyambeduProduct', select: 'name images unit currentPrice' } })
      .sort({ 'approval.requestedAt': -1 }).limit(300).lean();
    const listings = await ExpressOnlineListing.find({ product: { $in: rows.map(r => r.product?._id).filter(Boolean) } }).select('store product isEnabled price mrp').lean();
    const lk = Object.fromEntries(listings.map(l => [`${l.store}:${l.product}`, l]));
    const items = rows.map(r => {
      const l = lk[`${r.store?._id}:${r.product?._id}`];
      const p = r.product || {};
      return {
        _id: r._id, store: r.store ? { _id: r.store._id, name: r.store.name } : null,
        name: p.koyambeduProduct?.name || p.name || 'Product', unit: p.unit,
        source: p.koyambeduProduct ? 'Koyambedu product' : (p.ownerStore ? "Owner's own product" : 'Express product'),
        costPrice: p.procurementBaseCost ?? null, koyambeduPrice: p.koyambeduProduct?.currentPrice ?? null,
        sellingPrice: r.priceOverride ?? l?.price ?? null, mrp: l?.mrp ?? null, wantsOnline: !!l?.isEnabled,
        stockQty: r.stockQty, status: r.approval?.status || 'approved', note: r.approval?.note || null,
        requestedAt: r.approval?.requestedAt, decidedAt: r.approval?.decidedAt, decidedBy: r.approval?.decidedBy,
      };
    });
    const cfg = await ExpressMarginConfig.findOne({ key: 'default' }).select('productApprovalRequired').lean();
    res.json({ success: true, items, productApprovalRequired: cfg ? cfg.productApprovalRequired !== false : true });
  } catch (err) {
    console.error('[expressOwner.adminListApprovals]', err);
    fail(res, 500, 'Failed to load approvals');
  }
};

// POST /express/admin/approvals/decide { ids: [storeProductId], decision: 'approve'|'reject', note }
const adminDecideApprovals = async (req, res) => {
  try {
    const { ids, decision, note } = req.body || {};
    if (!Array.isArray(ids) || !ids.length) return fail(res, 400, 'Select at least one item');
    if (!['approve', 'reject'].includes(decision)) return fail(res, 400, 'Decision must be approve or reject');
    if (decision === 'reject' && !String(note || '').trim()) return fail(res, 400, 'Give a reason when rejecting');
    const r = await ExpressStoreProduct.updateMany(
      { _id: { $in: ids } },
      { $set: {
        'approval.status': decision === 'approve' ? 'approved' : 'rejected',
        'approval.decidedAt': new Date(), 'approval.decidedBy': req.user?.name || 'Admin',
        'approval.note': decision === 'reject' ? String(note).trim() : null,
      } }
    );
    try { await ExpressAuditLog.create({ actorType: 'admin', actorName: req.user?.name || 'Admin', action: `product.${decision}`, meta: { ids, note } }); } catch (_) {}
    res.json({ success: true, updated: r.modifiedCount ?? r.nModified ?? 0 });
  } catch (err) {
    console.error('[expressOwner.adminDecideApprovals]', err);
    fail(res, 500, 'Failed to save decision');
  }
};

// PATCH /express/admin/approvals/setting { required: bool }
const adminSetApprovalRequired = async (req, res) => {
  try {
    await ExpressMarginConfig.updateOne({ key: 'default' }, { $set: { productApprovalRequired: !!req.body.required } }, { upsert: true });
    res.json({ success: true, productApprovalRequired: !!req.body.required });
  } catch (err) { fail(res, 500, 'Failed to save setting'); }
};

// ── Store GST / billing profile (set ONCE; locked after first final invoice) ──
const { GSTIN_RE, stateFromPin } = require('../utils/expressInvoice');
const CORE_GST_FIELDS = ['registered', 'gstin', 'legalName', 'stateCode', 'pan', 'invoicePrefix'];
function validGstFields(b) {
  if (b.gstRate !== undefined && b.gstRate !== '' && b.gstRate !== null && !(Number(b.gstRate) >= 0 && Number(b.gstRate) <= 28)) return 'GST % must be between 0 and 28';
  if (b.hsnCode !== undefined && b.hsnCode !== null && !/^\d{4,8}$/.test(String(b.hsnCode).trim())) return 'Every product needs a valid HSN code (4–8 digits)';
  return null;
}

const getGst = async (req, res) => {
  try {
    const store = await ExpressStore.findById(req.manager.store).select('name code address pincode gst').lean();
    if (!store) return fail(res, 404, 'Store not found');
    const g = store.gst || {};
    res.json({ success: true, gst: { ...g, invoiceCounter: undefined }, storeName: store.name, locked: !!g.lockedAt, complete: !!(g.legalName && (g.address || store.address)) });
  } catch (err) { fail(res, 500, 'Failed to load GST profile'); }
};

const saveGst = async (req, res) => {
  try {
    const store = await ExpressStore.findById(req.manager.store);
    if (!store) return fail(res, 404, 'Store not found');
    const b = req.body || {};
    const cur = store.gst ? store.gst.toObject() : {};
    const locked = !!cur.lockedAt && !req.manager.isAdmin;
    const next = {};

    const str = (v) => (v === undefined || v === null ? undefined : String(v).trim());
    for (const k of ['legalName', 'tradeName', 'address', 'pincode', 'fssai', 'hsnDefault', 'invoicePrefix', 'pan']) if (b[k] !== undefined) next[k] = str(b[k]) || null;
    if (b.registered !== undefined) next.registered = !!b.registered;
    if (b.gstin !== undefined) next.gstin = str(b.gstin) ? String(b.gstin).trim().toUpperCase() : null;
    for (const k of ['defaultGstRate', 'deliveryGstRate']) if (b[k] !== undefined && b[k] !== '') {
      const v = Number(b[k]); if (!(v >= 0 && v <= 28)) return fail(res, 400, 'GST % must be between 0 and 28'); next[k] = v;
    }
    if (next.hsnDefault && !/^\d{4,8}$/.test(next.hsnDefault)) return fail(res, 400, 'HSN code must be 4–8 digits');
    if (next.pincode && !/^\d{6}$/.test(next.pincode)) return fail(res, 400, 'Pincode must be 6 digits');
    if (next.pan && !/^[A-Z]{5}\d{4}[A-Z]$/.test(next.pan)) return fail(res, 400, 'PAN looks wrong (e.g. ABCDE1234F)');

    const merged = { ...cur, ...next };
    if (merged.registered) {
      if (!merged.gstin || !GSTIN_RE.test(merged.gstin)) return fail(res, 400, 'Enter a valid 15-character GSTIN (e.g. 33ABCDE1234F1Z5)');
      next.stateCode = merged.gstin.slice(0, 2);            // state is DEFINED by the GSTIN
      if (!merged.pan && !next.pan && !locked) next.pan = merged.gstin.slice(2, 12);
    } else {
      next.gstin = null;
      next.stateCode = stateFromPin(merged.pincode || store.pincode) || merged.stateCode || '33';
    }
    if (!merged.legalName) return fail(res, 400, 'Legal / business name is required — it appears on every invoice');
    if (!(merged.address || store.address)) return fail(res, 400, 'Business address is required');

    if (locked) {
      const changed = CORE_GST_FIELDS.filter((k) => next[k] !== undefined && String(next[k] ?? '') !== String(cur[k] ?? ''));
      if (changed.length) return fail(res, 403, `GST identity is locked because invoices have been issued (${changed.join(', ')}). Ask Eptomart admin to change it.`);
    }
    for (const [k, v] of Object.entries(next)) store.set(`gst.${k}`, v);
    if (!cur.completedAt) store.set('gst.completedAt', new Date());
    await store.save();
    await audit(req, 'owner.gst-save', { registered: !!merged.registered, gstin: merged.gstin || null });
    const g = store.gst.toObject(); delete g.invoiceCounter;
    res.json({ success: true, gst: g, locked: !!g.lockedAt });
  } catch (err) {
    console.error('[expressOwner.saveGst]', err);
    fail(res, 500, 'Failed to save GST profile');
  }
};

// PATCH /owner/items/:productId/limits — set / clear MY store's minimum and maximum order quantity.
// body: { min: number | null, max: number | null }. null/'' = back to the product's default. Only keys sent are changed.
const setItemLimits = async (req, res) => {
  try {
    const storeId = String(req.manager.store);
    const sp = await ExpressStoreProduct.findOne({ store: storeId, product: req.params.productId }).populate({ path: 'product', select: 'minOrderQty maxOrderQty' });
    if (!sp) return fail(res, 404, 'This product is not in your store');
    const parse = (v) => (v === null || v === '' || v === undefined) ? null : Number(v);
    const set = {}; const unset = {};
    for (const [key, field] of [['min', 'minQtyOverride'], ['max', 'maxQtyOverride']]) {
      if (!(key in (req.body || {}))) continue;
      const v = parse(req.body[key]);
      if (v === null) unset[field] = 1;
      else if (!Number.isFinite(v) || v <= 0) return fail(res, 400, `${key === 'min' ? 'Minimum' : 'Maximum'} quantity must be a positive number`);
      else set[field] = v;
    }
    const minNow = 'minQtyOverride' in set ? set.minQtyOverride : ('minQtyOverride' in unset ? sp.product?.minOrderQty : ExpressStoreProduct.effectiveMin(sp, sp.product));
    const maxNow = 'maxQtyOverride' in set ? set.maxQtyOverride : ('maxQtyOverride' in unset ? sp.product?.maxOrderQty : ExpressStoreProduct.effectiveMax(sp, sp.product));
    if (minNow != null && maxNow != null && Number(maxNow) < Number(minNow)) return fail(res, 400, 'Maximum cannot be less than the minimum');
    const upd = {}; if (Object.keys(set).length) upd.$set = set; if (Object.keys(unset).length) upd.$unset = unset;
    if (Object.keys(upd).length) { await ExpressStoreProduct.updateOne({ _id: sp._id }, upd); try { require('../utils/ttlCache').invalidate(`express:cat:${storeId}`); } catch { /* ignore */ } }
    const fresh = await ExpressStoreProduct.findById(sp._id).lean();
    res.json({ success: true, minQty: ExpressStoreProduct.effectiveMin(fresh, sp.product), maxQty: ExpressStoreProduct.effectiveMax(fresh, sp.product),
      minQtyCustom: fresh.minQtyOverride != null, maxQtyCustom: fresh.maxQtyOverride != null });
  } catch (err) {
    console.error('[expressOwner.setItemLimits]', err);
    fail(res, 500, 'Failed to save limits');
  }
};

// PATCH /owner/items/:productId/plu — set / clear MY store's code for a product.
// body: { plu: 1–9999 | null }. null/'' removes the override (back to the system code).
// The code must not clash with any other product's code in this store (override or system).
const setItemPlu = async (req, res) => {
  try {
    const storeId = String(req.manager.store);
    const pop = { path: 'product', select: 'plu name koyambeduProduct', populate: { path: 'koyambeduProduct', select: 'name' } };
    const sp = await ExpressStoreProduct.findOne({ store: storeId, product: req.params.productId }).populate(pop);
    if (!sp) return fail(res, 404, 'This product is not in your store');
    const raw = req.body?.plu;
    if (raw === null || raw === '' || raw === undefined) {
      await ExpressStoreProduct.updateOne({ _id: sp._id }, { $unset: { pluOverride: 1 } });
      return res.json({ success: true, plu: sp.product?.plu ?? null, systemPlu: sp.product?.plu ?? null, pluIsCustom: false });
    }
    const code = Number(raw);
    if (!Number.isInteger(code) || code < 1 || code > 9999) return fail(res, 400, 'Code must be a whole number from 1 to 9999');
    const others = await ExpressStoreProduct.find({ store: storeId, _id: { $ne: sp._id } }).populate(pop).lean();
    const clash = others.find(o => ExpressStoreProduct.effectivePlu(o) === code);
    if (clash) return fail(res, 409, `Code ${code} is already used by "${clash.product?.koyambeduProduct?.name || clash.product?.name || 'another product'}" in your store`);
    if (code === sp.product?.plu) await ExpressStoreProduct.updateOne({ _id: sp._id }, { $unset: { pluOverride: 1 } });
    else await ExpressStoreProduct.updateOne({ _id: sp._id }, { $set: { pluOverride: code } });
    res.json({ success: true, plu: code, systemPlu: sp.product?.plu ?? null, pluIsCustom: code !== sp.product?.plu });
  } catch (err) {
    if (err.code === 11000) return fail(res, 409, 'That code is already used in your store');
    console.error('[expressOwner.setItemPlu]', err);
    fail(res, 500, 'Failed to save code');
  }
};

// POST /owner/items/:productId/stock — one place for every stock movement at MY store.
// body: { action: 'add' | 'set' | 'loss' | 'empty' | 'a88', qty, reason }
//   add   +qty (manual receipt; for A88-connected stores only own products — Koyambedu items use 'a88')
//   set   count correction to an exact quantity (lowering it is recorded as a loss)
//   loss  wastage / spoilage / damage — reason required
//   empty write the whole remaining stock off as a loss
//   a88   pull qty from A88 (billed to this store at landing cost)
const setItemStock = async (req, res) => {
  try {
    const storeId = String(req.manager.store);
    const { action } = req.body;
    const qty = Number(req.body.qty);
    const reason = String(req.body.reason || '').trim().slice(0, 200);
    const sp = await ExpressStoreProduct.findOne({ store: storeId, product: req.params.productId }).populate('product', 'koyambeduProduct name');
    if (!sp) return fail(res, 404, 'This product is not in your store');
    // Online-only / always-in-stock store: stock is unlimited — the owner only stocks an item OUT or back IN
    if (await require('../services/expressStoreMode').isAlwaysInStock(storeId)) {
      if (action !== 'out' && action !== 'in') return fail(res, 400, 'This store is always in stock — use Stock out / Back in stock');
      sp.manualOut = action === 'out'; await sp.save();
      await ExpressStockLog.create({ store: storeId, product: sp.product._id, type: action === 'out' ? 'loss' : 'addition', qty: 0, previousQty: sp.stockQty || 0, newQty: sp.stockQty || 0,
        reason: action === 'out' ? 'Stocked out by owner' : 'Back in stock', actorType: 'store_manager', actorName: req.manager.name, acknowledged: true }).catch(() => {});
      await audit(req, `owner.stock.${action}`, { productId: sp.product._id });
      return res.json({ success: true, manualOut: sp.manualOut });
    }
    const prev = sp.stockQty || 0;
    const a88 = require('../services/a88Service');
    const linked = await a88.linkedPartyForStore(storeId);
    const log = (type, q, newQty, why) => ExpressStockLog.create({
      store: storeId, product: sp.product._id, type, qty: q, previousQty: prev, newQty, reason: why,
      actorType: 'store_manager', actorName: req.manager.name, acknowledged: true });

    if (action === 'a88') {
      if (!linked) return fail(res, 400, 'This store is not connected to A88');
      if (!(qty > 0)) return fail(res, 400, 'Enter a quantity');
      const r = await a88.supplyProductToStore({ storeId, expressProductId: sp.product._id, qty, reason: reason || 'Requested from A88' });
      return res.json({ success: true, stockQty: r.stockQty, supplied: r.supplied, short: r.short });
    }
    if (action === 'add') {
      if (!(qty > 0)) return fail(res, 400, 'Enter a quantity greater than 0');
      if (linked && sp.product.koyambeduProduct) return fail(res, 400, 'Connected to A88 — use "Get from A88" to add stock');
      sp.stockQty = prev + qty; await sp.save();
      await log('addition', qty, sp.stockQty, reason || 'Added by store owner');
    } else if (action === 'set') {
      if (!Number.isFinite(qty) || qty < 0) return fail(res, 400, 'Enter a valid quantity');
      if (qty > prev && linked && sp.product.koyambeduProduct) return fail(res, 400, 'Connected to A88 — use "Get from A88" to add stock');
      if (qty === prev) return res.json({ success: true, stockQty: prev });
      if (qty < prev && !reason) return fail(res, 400, 'Give a reason for reducing stock (e.g. spoilage, count correction)');
      sp.stockQty = qty; await sp.save();
      await log(qty > prev ? 'addition' : 'loss', Math.abs(qty - prev), qty, reason || 'Stock count correction');
    } else if (action === 'loss' || action === 'empty') {
      if (!reason) return fail(res, 400, 'A reason is required to record a loss');
      const lost = action === 'empty' ? prev : Math.min(qty, prev);
      if (!(lost > 0)) return fail(res, 400, action === 'empty' ? 'There is no stock to empty' : 'Enter a loss quantity greater than 0');
      sp.stockQty = Math.max(0, prev - lost); await sp.save();
      await log('loss', lost, sp.stockQty, reason);
    } else return fail(res, 400, 'Unknown stock action');

    await audit(req, `owner.stock.${action}`, { productId: sp.product._id, qty: Number.isFinite(qty) ? qty : undefined, reason: reason || undefined });
    res.json({ success: true, stockQty: sp.stockQty });
  } catch (err) {
    if (err?.status) return fail(res, err.status, err.message);
    console.error('[expressOwner.setItemStock]', err);
    fail(res, 500, 'Failed to update stock');
  }
};


// ── Purchases & day P&L ──────────────────────────────────────────────────
// Items that went out in paid, non-cancelled orders (default: today, IST) with what they sold for, plus a profit summary that
// includes packing + transport. Costs themselves are edited with the normal item endpoints (saveItem / setItemLimits).
const istStart = (v) => new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? `${v}T00:00:00.000+05:30` : v);
const istEnd = (v) => new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? `${v}T23:59:59.999+05:30` : v);
const r2p = (n) => Math.round((Number(n) || 0) * 100) / 100;

async function costMapFor(storeId, productIds) {
  const [sps, prods] = await Promise.all([
    ExpressStoreProduct.find({ store: storeId, product: { $in: productIds } }).select('product costPrice').lean(),
    ExpressProduct.find({ _id: { $in: productIds } }).select('procurementBaseCost').lean(),
  ]);
  const base = Object.fromEntries(prods.map(p => [String(p._id), p.procurementBaseCost]));
  const out = {};
  for (const id of productIds) out[String(id)] = null;
  for (const p of prods) out[String(p._id)] = base[String(p._id)] ?? null;
  for (const s of sps) if (s.costPrice != null) out[String(s.product)] = s.costPrice;
  return out;
}

const purchasesReport = async (req, res) => {
  try {
    const storeId = new (require('mongoose').Types.ObjectId)(String(req.manager.store));
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const from = req.query.from === 'all' ? null : (req.query.from || today);
    const to = req.query.to === 'all' ? null : (req.query.to || today);
    const filter = { store: storeId, paymentStatus: 'paid', orderStatus: { $ne: 'cancelled' } };
    if (from || to) { filter.createdAt = {}; if (from) filter.createdAt.$gte = istStart(from); if (to) filter.createdAt.$lte = istEnd(to); }
    const orders = await ExpressOrder.find(filter).select('orderId items pricing deliveryExpense').lean();
    const byProd = new Map();
    for (const o of orders) for (const it of (o.items || [])) {
      if (it.status === 'declined') continue;
      const k = String(it.product);
      const row = byProd.get(k) || { productId: k, name: it.name, unit: it.unit, qtySold: 0, revenue: 0 };
      row.qtySold = r2p(row.qtySold + (Number(it.quantity) || 0)); row.revenue = r2p(row.revenue + (Number(it.lineTotal) || 0));
      byProd.set(k, row);
    }
    const ids = [...byProd.keys()];
    const costs = await costMapFor(storeId, ids);
    const items = [...byProd.values()].map(r => ({ ...r, cost: costs[r.productId] ?? null, costTotal: costs[r.productId] != null ? r2p(costs[r.productId] * r.qtySold) : null }))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    let itemsRevenue = 0, delivery = 0, platform = 0, coupon = 0, transport = 0, packing = 0, riderCost = 0, rzp = 0, refunded = 0;
    for (const o of orders) {
      const p = o.pricing || {};
      itemsRevenue += (o.items || []).filter(i => i.status !== 'declined').reduce((a, i) => a + (Number(i.lineTotal) || 0), 0);
      delivery += p.deliveryFee || 0; platform += p.platformFee || 0; coupon += p.couponDiscount || 0;
      transport += p.transportCharge || 0; packing += p.packingCharge || 0; rzp += p.razorpayFee || 0; refunded += p.refundedAmount || 0;
      riderCost += o.deliveryExpense?.amount || 0;
    }
    const purchaseCost = items.reduce((a, i) => a + (i.costTotal || 0), 0);
    const missingCost = items.filter(i => i.cost == null).length;
    const income = itemsRevenue + delivery + platform - coupon;
    const profit = income - purchaseCost - transport - packing - riderCost - rzp;
    res.json({ success: true, range: { from, to }, orderCount: orders.length, items, missingCost,
      summary: { itemsRevenue: r2p(itemsRevenue), delivery: r2p(delivery), platform: r2p(platform), coupon: r2p(coupon), purchaseCost: r2p(purchaseCost),
        transport: r2p(transport), packing: r2p(packing), riderCost: r2p(riderCost), razorpayFee: r2p(rzp), refunded: r2p(refunded), profit: r2p(profit) } });
  } catch (err) {
    console.error('[expressOwner.purchasesReport]', err);
    fail(res, 500, 'Failed to load purchases');
  }
};

// Stamp today's (or the chosen range's) orders with the CURRENT purchase costs so the bill-wise P&L matches what was just entered.
const applyPurchaseCosts = async (req, res) => {
  try {
    const storeId = String(req.manager.store);
    const from = req.body.from, to = req.body.to;
    const filter = { store: storeId, paymentStatus: 'paid', orderStatus: { $ne: 'cancelled' } };
    if (from || to) { filter.createdAt = {}; if (from) filter.createdAt.$gte = istStart(from); if (to) filter.createdAt.$lte = istEnd(to); }
    const orders = await ExpressOrder.find(filter);
    const ids = [...new Set(orders.flatMap(o => (o.items || []).map(i => String(i.product))))];
    const costs = await costMapFor(storeId, ids);
    let updated = 0;
    for (const o of orders) {
      const total = (o.items || []).filter(i => i.status !== 'declined').reduce((a, i) => a + (costs[String(i.product)] || 0) * (Number(i.quantity) || 0), 0);
      if (r2p(total) !== r2p(o.pricing.itemsProcurementCost)) { o.pricing.itemsProcurementCost = r2p(total); await o.save(); updated++; }
    }
    await audit(req, 'owner.apply-purchase-costs', { orders: orders.length, updated, from, to });
    res.json({ success: true, orders: orders.length, updated });
  } catch (err) {
    console.error('[expressOwner.applyPurchaseCosts]', err);
    fail(res, 500, 'Failed to update the P&L');
  }
};

// ── Wallet top-up by the store owner: spendable ONLY at this owner's store ──
const walletSvcO = require('../services/expressWalletService');
const findCustomer = async (phone) => {
  const p = String(phone || '').replace(/\D/g, '').slice(-10);
  if (p.length !== 10) return null;
  return User.findOne({ phone: p }).select('name phone').lean();
};
const ownerWalletLookup = async (req, res) => {
  try {
    const u = await findCustomer(req.query.phone);
    if (!u) return fail(res, 404, 'No customer found with this mobile number');
    const v = await walletSvcO.getView(u._id);
    const mine = v.storeCredits.find(c => String(c.store) === String(req.manager.store))?.balance || 0;
    res.json({ success: true, customer: { name: u.name, phone: u.phone }, general: v.general, thisStoreCredit: mine });
  } catch (err) { fail(res, 500, 'Lookup failed'); }
};
const ownerWalletCredit = async (req, res) => {
  try {
    const u = await findCustomer(req.body.phone);
    if (!u) return fail(res, 404, 'No customer found with this mobile number');
    const amount = r2p(req.body.amount);
    if (!(amount > 0) || amount > 50000) return fail(res, 400, 'Enter an amount between ₹1 and ₹50,000');
    await walletSvcO.creditStore(u._id, req.manager.store, amount, 'owner_credit', { note: String(req.body.note || '').slice(0, 120) || 'Added by store owner', by: req.manager.name });
    await audit(req, 'owner.wallet-credit', { customer: u.phone, amount });
    res.json({ success: true, message: `₹${amount} added — usable only at your store` });
  } catch (err) { console.error('[expressOwner.walletCredit]', err); fail(res, 500, 'Failed to add wallet money'); }
};

module.exports = {
  purchasesReport, applyPurchaseCosts, ownerWalletLookup, ownerWalletCredit,
  getPriceReview, ackPriceReview, translateName, setCategoryPhoto, setItemStock, setItemPlu, setItemLimits, generateDescription, getShopLayout, setShopLayout, listCategories, createCategory, renameCategory, deleteCategory,
  getGst, saveGst,
  getStoreSettings, updateMyDeliverySlots, updateMyDeliveryFee, toggleMyPause, toggleMyOnlineShop,
  adminListApprovals, adminDecideApprovals, adminSetApprovalRequired,
  listTeam, addTeamMember, updateTeamMember, removeTeamMember, getAlerts, setAlerts,
  ownerAccess,
  listCatalog, saveItem, createOwnProduct, updateOwnProduct, deleteOwnProduct, bulkDelete, uploadImage, removeItem,
  listMyPOSUsers, createMyPOSUser, updateMyPOSUser,
  myAccounts, myExpenses, addMyExpense, deleteMyExpense, overview,
  adminStoreAccounts,
};
