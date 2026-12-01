// ============================================
// A88 SERVICE — central inventory, daily landing cost, stock-out and billing.
// Pure helpers (top) are unit-tested without a database; DB functions below use them.
// ============================================
const { A88Item, A88Lot, A88Purchase, A88Settlement, A88Store, A88Movement, A88Bill } = require('../models/A88');

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const r4 = (n) => Math.round((Number(n) || 0) * 10000) / 10000;
const GRADE_LABEL = { premium: 'Premium', mixed: 'Mixed', economy: 'Economy' };

class A88Error extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

// IST calendar day (YYYY-MM-DD)
const istDay = (d = new Date()) => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10);
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));

// ── Pure helpers ─────────────────────────────────────────────────────────────
/** Shared day expenses ÷ total kg purchased = overhead ₹ per kg (added to every graded kg). */
function overheadPerKg({ loadman = 0, eb = 0, rent = 0, other = 0 }, totalKg) {
  const totalExpense = r2((+loadman || 0) + (+eb || 0) + (+rent || 0) + (+other || 0));
  if (!(totalKg > 0)) return { totalExpense, perKg: 0 };
  return { totalExpense, perKg: r4(totalExpense / totalKg) };
}
/** Purchase cost is spread across the kg that survive grading (wastage is absorbed by good kg). */
function lotBuyRate(totalCost, gradedKg) { return gradedKg > 0 ? r4(totalCost / gradedKg) : 0; }
const landingOf = (lot) => r4((lot.buyRate || 0) + (lot.overheadPerKg || 0));
/** Oldest lots first. Returns { take:[{lot,qty}], short } — short > 0 means not enough stock. */
function planFifo(lots, qty) {
  let need = qty; const take = [];
  for (const lot of [...lots].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
    if (need <= 1e-9) break;
    const q = Math.min(lot.qtyLeft, need);
    if (q > 1e-9) { take.push({ lot, qty: r4(q) }); need = r4(need - q); }
  }
  return { take, short: need > 1e-9 ? r4(need) : 0 };
}

// ── Catalogue (inherits every Koyambedu product) ─────────────────────────────
const itemsForProduct = (p) => {
  const unit = p.stockUnit || p.unit || 'kg';
  if (p.gradesEnabled && p.grades?.length) {
    return p.grades.map(g => ({ gradeKey: g.gradeKey, name: `${p.name} (${g.gradeName || GRADE_LABEL[g.gradeKey] || g.gradeKey})`, unit }));
  }
  return [{ gradeKey: '', name: p.name, unit }];
};
async function syncCatalog() {
  const KoyambeduProduct = require('../models/KoyambeduProduct');
  const prods = await KoyambeduProduct.find({}).select('name unit stockUnit gradesEnabled grades').lean();
  const ops = [];
  for (const p of prods) for (const it of itemsForProduct(p)) {
    ops.push({ updateOne: { filter: { product: p._id, gradeKey: it.gradeKey },
      update: { $setOnInsert: { product: p._id, gradeKey: it.gradeKey, unit: it.unit, stockQty: 0 }, $set: { name: it.name } }, upsert: true } });
  }
  if (ops.length) await A88Item.bulkWrite(ops, { ordered: false });
  return { products: prods.length, items: ops.length };
}
async function ensureItem(productId, gradeKey = '') {
  let it = await A88Item.findOne({ product: productId, gradeKey });
  if (it) return it;
  await syncCatalog();
  it = await A88Item.findOne({ product: productId, gradeKey });
  return it;
}

// ── Daily purchase ───────────────────────────────────────────────────────────
async function assertDayOpen(date) {
  if (await A88Settlement.exists({ date })) throw new A88Error(`${date} is already settled. Purchases for a settled day can't be changed.`, 409);
}
async function recordPurchase({ date, productId, rate, purchasedQty, weightBefore, grades, note, userId }) {
  date = date || istDay();
  if (!isDay(date)) throw new A88Error('Invalid date');
  await assertDayOpen(date);
  const KoyambeduProduct = require('../models/KoyambeduProduct');
  const prod = await KoyambeduProduct.findById(productId).select('name unit stockUnit gradesEnabled grades').lean();
  if (!prod) throw new A88Error('Product not found', 404);
  rate = Number(rate); weightBefore = Number(weightBefore); purchasedQty = Number(purchasedQty ?? weightBefore);
  if (!(rate >= 0) || !(weightBefore > 0)) throw new A88Error('Enter the rate and the weight before grading');
  let gl = (Array.isArray(grades) ? grades : []).map(g => ({ gradeKey: g.gradeKey || '', weightAfter: Number(g.weightAfter) })).filter(g => g.weightAfter > 0);
  if (!gl.length) gl = [{ gradeKey: itemsForProduct(prod)[0].gradeKey, weightAfter: weightBefore }]; // ungraded: whole lot
  const gradedKg = r4(gl.reduce((s, g) => s + g.weightAfter, 0));
  if (gradedKg > weightBefore + 0.001) throw new A88Error(`Weight after grading (${gradedKg} kg) can't be more than before grading (${weightBefore} kg)`);
  const valid = new Set(itemsForProduct(prod).map(i => i.gradeKey));
  for (const g of gl) if (!valid.has(g.gradeKey)) throw new A88Error(`Grade "${g.gradeKey}" is not set up for ${prod.name}`);

  const totalCost = r2(rate * weightBefore);
  const buyRate = lotBuyRate(totalCost, gradedKg);
  const purchase = new A88Purchase({ date, product: prod._id, name: prod.name, unit: prod.stockUnit || prod.unit || 'kg',
    purchasedQty, weightBefore, rate, totalCost, note, enteredBy: userId, lines: [] });
  for (const g of gl) {
    const item = await ensureItem(prod._id, g.gradeKey);
    if (!item) throw new A88Error('Could not create inventory item');
    const lot = await A88Lot.create({ item: item._id, purchase: purchase._id, date, qtyIn: g.weightAfter, qtyLeft: g.weightAfter, buyRate });
    await A88Item.updateOne({ _id: item._id }, { $inc: { stockQty: g.weightAfter } });
    purchase.lines.push({ item: item._id, gradeKey: g.gradeKey, weightAfter: g.weightAfter, lot: lot._id });
  }
  await purchase.save();
  await allocatePending().catch(e => console.error('[a88] allocatePending', e.message));
  return purchase;
}
async function deletePurchase(id) {
  const p = await A88Purchase.findById(id);
  if (!p) throw new A88Error('Purchase not found', 404);
  await assertDayOpen(p.date);
  const lots = await A88Lot.find({ _id: { $in: p.lines.map(l => l.lot) } });
  if (lots.some(l => l.qtyLeft < l.qtyIn - 1e-9)) throw new A88Error('Part of this purchase has already been sold or transferred');
  for (const l of lots) await A88Item.updateOne({ _id: l.item }, { $inc: { stockQty: -l.qtyIn } });
  await A88Lot.deleteMany({ _id: { $in: lots.map(l => l._id) } });
  await p.deleteOne();
}

// ── Daily settlement → landing cost ──────────────────────────────────────────
async function settleDay({ date, loadman, eb, rent, other, userId }) {
  date = date || istDay();
  if (!isDay(date)) throw new A88Error('Invalid date');
  if (await A88Bill.exists({ date })) throw new A88Error('Bills are already generated for this day, so expenses are locked.', 409);
  const purchases = await A88Purchase.find({ date }).select('weightBefore').lean();
  const totalKg = r4(purchases.reduce((s, p) => s + p.weightBefore, 0));
  if (!(totalKg > 0)) throw new A88Error('No purchases entered for this day');
  const exp = { loadman: +loadman || 0, eb: +eb || 0, rent: +rent || 0, other: +other || 0 };
  const { totalExpense, perKg } = overheadPerKg(exp, totalKg);
  await A88Lot.updateMany({ date }, { $set: { overheadPerKg: perKg, settled: true } });
  return A88Settlement.findOneAndUpdate({ date }, { $set: { ...exp, totalExpense, totalKg, perKg, settledAt: new Date(), settledBy: userId } }, { upsert: true, new: true });
}
/** Re-open a settled day (only while no bill has been raised). */
async function reopenDay(date) {
  if (await A88Bill.exists({ date })) throw new A88Error('Bills already generated for this day', 409);
  await A88Lot.updateMany({ date }, { $set: { overheadPerKg: 0, settled: false } });
  await A88Settlement.deleteOne({ date });
}

// ── Stock-out (orders & transfers) ───────────────────────────────────────────
async function _deduct(item, qty, done, allowShort = false) {
  const lots = await A88Lot.find({ item: item._id, qtyLeft: { $gt: 0 } }).lean();
  const { take, short } = planFifo(lots, qty);
  if (short > 0 && !allowShort) throw new A88Error(`Not enough A88 stock for ${item.name}: need ${qty} ${item.unit}, available ${r4(qty - short)}`, 409);
  const used = [];
  for (const t of take) {
    const ok = await A88Lot.findOneAndUpdate({ _id: t.lot._id, qtyLeft: { $gte: t.qty } }, { $inc: { qtyLeft: -t.qty } });
    if (!ok) throw new A88Error(`Stock for ${item.name} just changed, please retry`, 409);
    used.push({ lot: t.lot._id, qty: t.qty }); done.push({ lot: t.lot._id, qty: t.qty, item: item._id });
  }
  const taken = r4(qty - short);
  if (taken > 0) { await A88Item.updateOne({ _id: item._id }, { $inc: { stockQty: -taken } }); done.push({ itemOnly: item._id, qty: taken }); }
  return { used, taken, short: r4(short) };
}
async function _undo(done) {
  for (const d of done) {
    if (d.itemOnly) await A88Item.updateOne({ _id: d.itemOnly }, { $inc: { stockQty: d.qty } });
    else await A88Lot.updateOne({ _id: d.lot }, { $inc: { qtyLeft: d.qty } });
  }
}
/**
 * Take stock for a party. requests: [{ product, gradeKey, qty }] or [{ item, qty }].
 * All-or-nothing: if any line is short, nothing is deducted.
 */
async function takeStock({ partyId, requests, type, order, orderId, date, allowShort = false }) {
  const done = []; const lines = [];
  try {
    for (const rq of requests) {
      const qty = Number(rq.qty);
      if (!(qty > 0)) continue;
      const item = rq.item ? await A88Item.findById(rq.item) : await ensureItem(rq.product, rq.gradeKey || '');
      if (!item) throw new A88Error('Item is not in A88 inventory', 404);
      const r = await _deduct(item, qty, done, allowShort);
      lines.push({ item: item._id, name: item.name, unit: item.unit, qty, taken: r.taken, short: r.short, lots: r.used });
    }
    if (!lines.length) throw new A88Error('Nothing to take');
    return await A88Movement.create({ date: date || istDay(), type, party: partyId, order: order || null, orderId, lines, pendingRefill: lines.some(l => l.short > 0) });
  } catch (e) { await _undo(done); throw e; }
}
/** Give stock back (cancelled order). */
async function reverseMovement(movementId) {
  const m = await A88Movement.findById(movementId);
  if (!m || m.reversed) return null;
  if (m.billed) throw new A88Error('Already billed — can\'t reverse', 409);
  for (const l of m.lines) {
    for (const u of l.lots) await A88Lot.updateOne({ _id: u.lot }, { $inc: { qtyLeft: u.qty } });
    const back = l.taken ?? l.qty;
    if (back > 0) await A88Item.updateOne({ _id: l.item }, { $inc: { stockQty: back } });
  }
  m.reversed = true; m.pendingRefill = false; await m.save();
  return m;
}

/** After a refill: give waiting orders their stock, oldest order first. */
async function allocatePending() {
  const moves = await A88Movement.find({ pendingRefill: true, reversed: false }).sort({ createdAt: 1 });
  let filled = 0;
  for (const m of moves) {
    for (const l of m.lines) {
      if (!(l.short > 0)) continue;
      const lots = await A88Lot.find({ item: l.item, qtyLeft: { $gt: 0 } }).lean();
      const { take } = planFifo(lots, l.short);
      let got = 0;
      for (const t of take) {
        const ok = await A88Lot.findOneAndUpdate({ _id: t.lot._id, qtyLeft: { $gte: t.qty } }, { $inc: { qtyLeft: -t.qty } });
        if (!ok) continue;
        const ex = l.lots.find(u => String(u.lot) === String(t.lot._id));
        if (ex) ex.qty = r4(ex.qty + t.qty); else l.lots.push({ lot: t.lot._id, qty: t.qty });
        got = r4(got + t.qty);
      }
      if (got > 0) {
        await A88Item.updateOne({ _id: l.item }, { $inc: { stockQty: -got } });
        l.taken = r4((l.taken || 0) + got); l.short = r4(l.short - got); filled++;
      }
    }
    m.pendingRefill = m.lines.some(l => l.short > 0.0001);
    await m.save();
  }
  return filled;
}
/** Orders waiting for stock + total shortage per item. */
async function listPending() {
  const moves = await A88Movement.find({ pendingRefill: true, reversed: false }).populate('party', 'name').sort({ createdAt: 1 }).lean();
  const need = new Map();
  for (const m of moves) for (const l of m.lines) if (l.short > 0) {
    const n = need.get(String(l.item)) || { item: l.item, name: l.name, unit: l.unit, short: 0 }; n.short = r4(n.short + l.short); need.set(String(l.item), n);
  }
  return { moves, need: [...need.values()].sort((a, b) => a.name.localeCompare(b.name)) };
}
/** Cancel an order that is still waiting for stock — a reason is mandatory. */
async function cancelBackorder(movementId, reason) {
  reason = String(reason || '').trim();
  if (reason.length < 3) throw new A88Error('Please give a reason for cancelling');
  const m = await A88Movement.findById(movementId);
  if (!m || m.reversed) throw new A88Error('Not found', 404);
  await reverseMovement(m._id);
  await A88Movement.updateOne({ _id: m._id }, { $set: { cancelReason: reason } });
  if (m.order) {
    const KoyambeduOrder = require('../models/KoyambeduOrder');
    const o = await KoyambeduOrder.findById(m.order);
    if (o && !['cancelled', 'delivered', 'dispatched'].includes(o.orderStatus)) {
      o.orderStatus = 'cancelled'; o.cancelReason = `A88 stock unavailable: ${reason}`;
      o.timeline.push({ event: 'cancelled', description: `Cancelled — A88 stock unavailable (${reason})`, actor: { role: 'admin', name: 'Super Admin' }, timestamp: new Date() });
      await o.save();
    }
  }
}

/** Cancelled A88 order → stock goes back to the shelf (no-op if already billed/reversed). */
async function reverseForOrder(orderId) {
  const m = await A88Movement.findOne({ order: orderId, type: 'order', reversed: false });
  if (m) await reverseMovement(m._id);
}

/** Koyambedu Daily order from a listed mobile → no gateway, A88 stock reduced. null if not an A88 customer. */
async function findStoreForPhone(phone) {
  const p = String(phone || '').replace(/\D/g, '').slice(-10);
  if (!p) return null;
  return A88Store.findOne({ kind: 'koyambedu', isActive: true, mobiles: p }).lean();
}
async function takeForOrder(store, order) {
  const requests = order.items.map(it => ({ product: it.product, gradeKey: it.gradeKey || '', qty: it.confirmedQty || it.orderedQty || it.quantity }));
  return takeStock({ partyId: store._id, requests, type: 'order', order: order._id, orderId: order.orderId, allowShort: true });
}

/** Express store linked to A88 draws stock into its own store stock (POS sells from it). */
async function transferToExpress({ partyId, lines, date }) {
  const party = await A88Store.findById(partyId).lean();
  if (!party || party.kind !== 'express' || !party.expressStore) throw new A88Error('Not an Express super store', 400);
  const ExpressProduct = require('../models/ExpressProduct');
  const ExpressStoreProduct = require('../models/ExpressStoreProduct');
  const items = await A88Item.find({ _id: { $in: lines.map(l => l.item) } }).lean();
  const map = new Map();
  for (const it of items) {
    const ep = await ExpressProduct.findOne({ koyambeduProduct: it.product }).select('_id').lean();
    if (!ep) throw new A88Error(`"${it.name}" is not listed in Express yet`, 400);
    map.set(String(it._id), ep._id);
  }
  const mv = await takeStock({ partyId, requests: lines.map(l => ({ item: l.item, qty: l.qty })), type: 'transfer', date });
  try {
    for (const l of lines) {
      await ExpressStoreProduct.updateOne({ store: party.expressStore, product: map.get(String(l.item)) },
        { $inc: { stockQty: Number(l.qty) }, $setOnInsert: { isAvailable: true } }, { upsert: true });
    }
  } catch (e) { await reverseMovement(mv._id); throw e; }
  return mv;
}

/**
 * Procurement cost per unit from A88 for the P&L: weighted-average landing cost of the most recent
 * purchase day on/before `cycle`, per P&L productKey (productId or productId__gradeKey).
 * Returns Map(productKey → { cost, provisional }).
 */
async function landingCostMap(cycle, productKeys) {
  const out = new Map();
  const ids = [...new Set([...productKeys].map(k => String(k).split('__')[0]).filter(k => /^[a-f0-9]{24}$/i.test(k)))];
  if (!ids.length) return out;
  const items = await A88Item.find({ product: { $in: ids } }).select('product gradeKey').lean();
  if (!items.length) return out;
  const lots = await A88Lot.find({ item: { $in: items.map(i => i._id) }, date: { $lte: cycle } }).select('item date qtyIn buyRate overheadPerKg settled').lean();
  const latest = new Map(); // item → latest date
  for (const l of lots) { const k = String(l.item); if (!latest.has(k) || l.date > latest.get(k)) latest.set(k, l.date); }
  const agg = new Map();
  for (const l of lots) {
    const k = String(l.item); if (l.date !== latest.get(k)) continue;
    const a = agg.get(k) || { v: 0, q: 0, prov: false }; a.v += l.qtyIn * landingOf(l); a.q += l.qtyIn; if (!l.settled) a.prov = true; agg.set(k, a);
  }
  for (const it of items) {
    const a = agg.get(String(it._id)); if (!a || !(a.q > 0)) continue;
    const key = it.gradeKey ? `${it.product}__${it.gradeKey}` : String(it.product);
    out.set(key, { cost: r2(a.v / a.q), provisional: a.prov });
  }
  return out;
}

// ── Express store ↔ A88 (owner-driven supply, price from landing cost, auto-refill) ──
const GRADE_ORDER = { premium: 0, mixed: 1, economy: 2, '': 3 };
const { memo: _memo, clear: _clear } = require('../utils/ttlCache');
async function linkedPartyForStore(storeId) {
  // Looked up on every shop/POS/cart call, but changes rarely → cached for 60 s (cleared when stores change)
  return _memo(`a88:link:${storeId}`, 60000, () => A88Store.findOne({ kind: 'express', isActive: true, expressStore: storeId }).lean());
}
async function _itemsForKbd(kbdId) {
  const items = await A88Item.find({ product: kbdId }).lean();
  return items.sort((a, b) => (GRADE_ORDER[a.gradeKey] ?? 9) - (GRADE_ORDER[b.gradeKey] ?? 9));
}
/** A88 view of one Koyambedu product: total stock + weighted landing cost of what is on the shelf. */
async function productSnapshot(kbdId) {
  const items = await _itemsForKbd(kbdId);
  if (!items.length) return { available: 0, landing: null, provisional: false };
  const lots = await A88Lot.find({ item: { $in: items.map(i => i._id) }, qtyLeft: { $gt: 0 } }).lean();
  let v = 0, q = 0, prov = false;
  for (const l of lots) { v += l.qtyLeft * landingOf(l); q += l.qtyLeft; if (!l.settled) prov = true; }
  return { available: r4(items.reduce((s, i) => s + (i.stockQty || 0), 0)), landing: q > 0 ? r2(v / q) : null, provisional: prov };
}
/** Batch version of productSnapshot for the catalogue: Map(kbdProductId → { available, landing, provisional }). */
async function snapshotsForProducts(kbdIds) {
  const out = new Map(); const ids = [...new Set(kbdIds.map(String))];
  if (!ids.length) return out;
  const items = await A88Item.find({ product: { $in: ids } }).select('product stockQty').lean();
  const byItem = new Map(items.map(i => [String(i._id), String(i.product)]));
  for (const i of items) { const k = String(i.product); const o = out.get(k) || { available: 0, v: 0, q: 0, provisional: false }; o.available = r4(o.available + (i.stockQty || 0)); out.set(k, o); }
  const lots = await A88Lot.find({ item: { $in: items.map(i => i._id) }, qtyLeft: { $gt: 0 } }).select('item qtyLeft buyRate overheadPerKg settled').lean();
  for (const l of lots) { const o = out.get(byItem.get(String(l.item))); if (!o) continue; o.v += l.qtyLeft * landingOf(l); o.q += l.qtyLeft; if (!l.settled) o.provisional = true; }
  for (const [k, o] of out) out.set(k, { available: o.available, landing: o.q > 0 ? r2(o.v / o.q) : null, provisional: o.provisional });
  return out;
}
/**
 * Owner asks A88 for stock → comes out of A88 (billed to the store at landing cost) and lands on the
 * store shelf. Takes what A88 has up to `qty` (best grade first). Returns the qty actually supplied.
 */
async function supplyProductToStore({ storeId, expressProductId, qty, reason }) {
  const ExpressProduct = require('../models/ExpressProduct');
  const ExpressStoreProduct = require('../models/ExpressStoreProduct');
  const ExpressStockLog = require('../models/ExpressStockLog');
  const party = await linkedPartyForStore(storeId);
  if (!party) throw new A88Error('This store is not connected to A88', 400);
  const ep = await ExpressProduct.findById(expressProductId).select('koyambeduProduct name').lean();
  if (!ep?.koyambeduProduct) throw new A88Error('This item is not stocked in A88', 400);
  qty = Number(qty);
  if (!(qty > 0)) throw new A88Error('Enter a quantity');
  const items = await _itemsForKbd(ep.koyambeduProduct);
  let need = qty; const requests = [];
  for (const it of items) { if (need <= 1e-9) break; const q = Math.min(it.stockQty || 0, need); if (q > 1e-9) { requests.push({ item: it._id, qty: r4(q) }); need = r4(need - q); } }
  if (!requests.length) throw new A88Error(`"${ep.name}" is out of stock in A88`, 409);
  const supplied = r4(requests.reduce((s, r) => s + r.qty, 0));
  await takeStock({ partyId: party._id, requests, type: 'transfer' });
  const prev = (await ExpressStoreProduct.findOne({ store: storeId, product: expressProductId }).select('stockQty').lean())?.stockQty || 0;
  const sp = await ExpressStoreProduct.findOneAndUpdate({ store: storeId, product: expressProductId },
    { $inc: { stockQty: supplied }, $setOnInsert: { isAvailable: true } }, { new: true, upsert: true });
  await ExpressStockLog.create({ store: storeId, product: expressProductId, type: 'addition', qty: supplied, previousQty: prev, newQty: sp.stockQty,
    reason: reason || 'Supplied from A88', actorType: 'admin', actorName: 'A88', acknowledged: true }).catch(() => {});
  return { supplied, short: r4(qty - supplied), stockQty: sp.stockQty };
}
/**
 * A88-connected store: what A88 could still supply per Express product (Map expressProductId → qty).
 * Added to the shelf stock so items with an empty shelf stay visible/sellable while A88 has them.
 * Empty Map for stores that are not connected.
 */
async function stockBoost(storeId, expressProductIds) {
  const out = new Map();
  try {
    if (!expressProductIds.length || !(await linkedPartyForStore(storeId))) return out;
    const ExpressProduct = require('../models/ExpressProduct');
    const eps = await ExpressProduct.find({ _id: { $in: expressProductIds }, koyambeduProduct: { $exists: true } }).select('koyambeduProduct').lean();
    const snaps = await snapshotsForProducts(eps.map(e => e.koyambeduProduct));
    for (const e of eps) { const a = snaps.get(String(e.koyambeduProduct))?.available; if (a > 0) out.set(String(e._id), a); }
  } catch (e) { console.error('[a88] stockBoost', e.message); }
  return out;
}
/** Right before a real sale deducts stock: if the shelf is short, pull the shortfall from A88 (never throws). */
async function pullForSale(storeId, expressProductId, qty) {
  try {
    if (!(await linkedPartyForStore(storeId))) return;
    const ExpressStoreProduct = require('../models/ExpressStoreProduct');
    const sp = await ExpressStoreProduct.findOne({ store: storeId, product: expressProductId }).select('stockQty').lean();
    const gap = r4(Number(qty) - (sp?.stockQty || 0));
    if (gap > 0) await supplyProductToStore({ storeId, expressProductId, qty: gap, reason: 'Pulled from A88 for a sale' });
  } catch (e) { /* A88 can't cover it — the normal stock check reports it */ }
}

/** After sales: top shelves back up to each item's refill level from A88 (best effort, never throws). */
async function autoRefillStore(storeId, expressProductIds) {
  try {
    if (!(await linkedPartyForStore(storeId))) return;
    const ExpressStoreProduct = require('../models/ExpressStoreProduct');
    const sps = await ExpressStoreProduct.find({ store: storeId, product: { $in: expressProductIds }, autoRefillTo: { $gt: 0 } }).select('product stockQty autoRefillTo').lean();
    for (const sp of sps) {
      const gap = r4(sp.autoRefillTo - (sp.stockQty || 0));
      if (gap > 0) await supplyProductToStore({ storeId, expressProductId: sp.product, qty: gap, reason: 'Auto refill from A88' }).catch(() => {});
    }
  } catch (e) { console.error('[a88] autoRefill', e.message); }
}

// ── Bills ────────────────────────────────────────────────────────────────────
async function generateBills(date) {
  date = date || istDay();
  if (!(await A88Settlement.exists({ date }))) throw new A88Error('Enter and save the day\'s expenses first');
  const moves = await A88Movement.find({ billed: false, reversed: false, date: { $lte: date } }).lean();
  const lotIds = [...new Set(moves.flatMap(m => m.lines.flatMap(l => l.lots.map(u => String(u.lot)))))];
  const lots = await A88Lot.find({ _id: { $in: lotIds } }).lean();
  const lotMap = new Map(lots.map(l => [String(l._id), l]));
  const byParty = new Map(); const skipped = [];
  for (const m of moves) {
    if (m.pendingRefill || m.lines.some(l => l.lots.some(u => !lotMap.get(String(u.lot))?.settled))) { skipped.push(m.orderId || String(m._id)); continue; }
    const k = String(m.party); if (!byParty.has(k)) byParty.set(k, []); byParty.get(k).push(m);
  }
  const bills = [];
  for (const [pid, ms] of byParty) {
    const party = await A88Store.findById(pid).lean();
    const agg = new Map();
    for (const m of ms) for (const l of m.lines) {
      const a = agg.get(String(l.item)) || { name: l.name, unit: l.unit, qty: 0, amount: 0 };
      for (const u of l.lots) { a.qty += u.qty; a.amount += u.qty * landingOf(lotMap.get(String(u.lot))); }
      agg.set(String(l.item), a);
    }
    const lines = [...agg.values()].map(a => ({ name: a.name, unit: a.unit, qty: r4(a.qty), rate: r2(a.amount / a.qty), amount: r2(a.amount) }));
    const total = r2(lines.reduce((s, l) => s + l.amount, 0));
    const seq = (await A88Bill.countDocuments({ date })) + 1;
    const bill = await A88Bill.create({ billNo: `A88-${date.replace(/-/g, '')}-${String(seq).padStart(2, '0')}`, date, party: pid, partyName: party?.name || '', lines, total });
    await A88Movement.updateMany({ _id: { $in: ms.map(m => m._id) } }, { $set: { billed: true, bill: bill._id } });
    bills.push(bill);
  }
  return { bills, skipped };
}

module.exports = {
  A88Error, istDay, isDay, overheadPerKg, lotBuyRate, landingOf, planFifo, itemsForProduct,
  landingCostMap, linkedPartyForStore, productSnapshot, snapshotsForProducts, stockBoost, pullForSale, supplyProductToStore, autoRefillStore, syncCatalog, ensureItem, recordPurchase, deletePurchase, settleDay, reopenDay,
  takeStock, reverseMovement, reverseForOrder, allocatePending, listPending, cancelBackorder, findStoreForPhone, takeForOrder, transferToExpress, generateBills,
};
