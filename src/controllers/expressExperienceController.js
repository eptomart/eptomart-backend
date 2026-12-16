// ============================================
// EPTOMART EXPRESS — customer experience extras (all additive, nothing here changes pricing/checkout rules):
//   buy-again + one-tap reorder · out-of-stock alternatives + "notify me" · best-coupon · post-delivery rating
//   with automatic goodwill credit · saved lists / weekly basket with reminders.
// ============================================
const ExpressOrder = require('../models/ExpressOrder');
const ExpressStoreProduct = require('../models/ExpressStoreProduct');
const ExpressProduct = require('../models/ExpressProduct');
const ExpressStockAlert = require('../models/ExpressStockAlert');
const ExpressList = require('../models/ExpressList');
const EptoFreshCoupon = require('../models/EptoFreshCoupon');
const walletSvc = require('../services/expressWalletService');
const { forUser } = require('../utils/couponUser');

const fail = (res, s, m) => res.status(s).json({ success: false, message: m });
const LIVE = { 'approval.status': { $nin: ['pending', 'rejected'] } };
const GOODWILL_MAX = Number(process.env.EXPRESS_GOODWILL_MAX || 50);   // ₹ cap per order
const GOODWILL_PCT = Number(process.env.EXPRESS_GOODWILL_PCT || 10);   // % of the unfresh items' value

// Run the existing addToCart handler for one item so every stock / min / max / store rule still applies.
async function addOne(req, storeId, productId, quantity) {
  const { addToCart } = require('./expressCustomerController');
  let out = { ok: false, message: '' };
  await addToCart({ ...req, body: { storeId, productId, quantity } }, {
    status() { return this; },
    json(b) { out = { ok: !!b.success, message: b.message || '' }; return this; },
  });
  return out;
}

// ── Buy again: this customer's most-ordered items that are available right now at the store ──
exports.frequentItems = async (req, res) => {
  try {
    const { storeId } = req.query;
    if (!storeId) return fail(res, 400, 'storeId is required');
    const rows = await ExpressOrder.aggregate([
      { $match: { buyer: req.user._id, orderStatus: { $nin: ['cancelled', 'placed'] } } },
      { $unwind: '$items' }, { $match: { 'items.status': { $ne: 'declined' } } },
      { $group: { _id: '$items.product', name: { $first: '$items.name' }, unit: { $first: '$items.unit' }, times: { $sum: 1 }, lastQty: { $last: '$items.quantity' }, last: { $max: '$createdAt' } } },
      { $sort: { times: -1, last: -1 } }, { $limit: 20 },
    ]);
    if (!rows.length) return res.json({ success: true, items: [] });
    const sps = await ExpressStoreProduct.find({ store: storeId, product: { $in: rows.map(r => r._id) }, isAvailable: true, stockQty: { $gt: 0 }, ...LIVE }).select('product').lean();
    const ok = new Set(sps.map(s => String(s.product)));
    res.json({ success: true, items: rows.filter(r => ok.has(String(r._id))).slice(0, 12).map(r => ({ productId: r._id, name: r.name, unit: r.unit, times: r.times, quantity: r.lastQty })) });
  } catch (e) { console.error('[express.frequentItems]', e); fail(res, 500, 'Failed to load'); }
};

// ── One-tap reorder of a past order into the cart ──
exports.reorder = async (req, res) => {
  try {
    const order = await ExpressOrder.findOne({ _id: req.params.orderId, buyer: req.user._id }).lean();
    if (!order) return fail(res, 404, 'Order not found');
    const added = [], skipped = [];
    for (const it of order.items.filter(i => i.status !== 'declined')) {
      const r = await addOne(req, order.store, it.product, it.quantity);
      (r.ok ? added : skipped).push(r.ok ? it.name : `${it.name} — ${r.message || 'unavailable'}`);
    }
    res.json({ success: true, storeId: order.store, added, skipped });
  } catch (e) { console.error('[express.reorder]', e); fail(res, 500, 'Could not reorder'); }
};

// ── Out of stock: similar items from the same store (same category first), and a back-in-stock request ──
exports.alternatives = async (req, res) => {
  try {
    const { storeId, productId } = req.params;
    const base = await ExpressProduct.findById(productId).select('category name').lean();
    const live = await ExpressStoreProduct.find({ store: storeId, isAvailable: true, stockQty: { $gt: 0 }, product: { $ne: productId }, ...LIVE })
      .populate({ path: 'product', select: 'name nameOverride category unit image koyambeduProduct', populate: { path: 'koyambeduProduct', select: 'name category images' } }).limit(300).lean();
    const cat = (p) => p?.category || p?.koyambeduProduct?.category || null;
    const bc = base?.category;
    const same = live.filter(sp => sp.product && bc && String(cat(sp.product)) === String(bc));
    const pool = (same.length ? same : []).slice(0, 8);
    res.json({ success: true, items: pool.map(sp => ({ productId: sp.product._id, name: sp.product.nameOverride || sp.product.koyambeduProduct?.name || sp.product.name, unit: sp.product.unit, price: sp.priceOverride ?? null })) });
  } catch (e) { console.error('[express.alternatives]', e); fail(res, 500, 'Failed'); }
};
exports.addStockAlert = async (req, res) => {
  try {
    const { storeId, productId } = req.body;
    if (!storeId || !productId) return fail(res, 400, 'storeId and productId are required');
    await ExpressStockAlert.updateOne({ user: req.user._id, store: storeId, product: productId }, { $set: { notifiedAt: null } }, { upsert: true });
    res.json({ success: true });
  } catch (e) { fail(res, 500, 'Failed'); }
};
exports.listStockAlerts = async (req, res) => {
  const a = await ExpressStockAlert.find({ user: req.user._id, notifiedAt: null }).select('store product').lean();
  res.json({ success: true, alerts: a });
};
// Called on a timer: tells people (WhatsApp, if configured) when a requested item is back, then closes the request.
exports.sweepStockAlerts = async () => {
  try {
    const open = await ExpressStockAlert.find({ notifiedAt: null }).limit(500).populate('user', 'name phone').lean();
    if (!open.length) return;
    const sps = await ExpressStoreProduct.find({ $or: open.map(o => ({ store: o.store, product: o.product })), isAvailable: true, stockQty: { $gt: 0 }, ...LIVE }).select('store product').lean();
    const back = new Set(sps.map(s => `${s.store}|${s.product}`));
    const { sendMetaWhatsApp } = require('../utils/sendWhatsApp');
    for (const o of open) {
      if (!back.has(`${o.store}|${o.product}`)) continue;
      const p = await ExpressProduct.findById(o.product).select('name nameOverride').lean();
      if (o.user?.phone) await sendMetaWhatsApp(o.user.phone, `Good news${o.user.name ? ' ' + o.user.name : ''}! ${p?.nameOverride || p?.name || 'An item you wanted'} is back in stock on Eptomart Express. Order now: https://www.eptomart.com/express`).catch(() => {});
      await ExpressStockAlert.updateOne({ _id: o._id }, { $set: { notifiedAt: new Date() } });
    }
  } catch (e) { console.error('[express.sweepStockAlerts]', e.message); }
};

// ── Best coupon for this cart: every coupon the customer can use right now, best saving first ──
exports.bestCoupon = async (req, res) => {
  try {
    const subtotal = Number(req.query.subtotal) || 0;
    const now = new Date();
    const cs = await EptoFreshCoupon.find({ isActive: true, requestStatus: { $in: ['admin_created', 'approved'] }, validFrom: { $lte: now }, validTo: { $gte: now }, assignedUser: forUser(req.user._id) }).lean();
    const firstDone = await ExpressOrder.exists({ buyer: req.user._id, orderStatus: { $nin: ['cancelled', 'payment_pending'] } });
    const out = [];
    for (const c of cs) {
      if (c.platformRestriction && !['all', 'express'].includes(c.platformRestriction)) continue;
      if (c.usedCount >= c.maxUsage || (c.firstOrderOnly && firstDone)) continue;
      const need = Math.max(0, (c.minOrderValue || 0) - subtotal);
      let d = c.discountType === 'flat' ? Math.min(c.discountValue, subtotal || c.discountValue) : ((subtotal || 0) * c.discountValue) / 100;
      if (c.discountType === 'percent' && c.maxDiscount) d = Math.min(d, c.maxDiscount);
      out.push({ code: c.code, description: c.description || '', discount: Math.round(d * 100) / 100, minOrderValue: c.minOrderValue || 0, applicable: need === 0, addMore: need });
    }
    out.sort((a, b) => (b.applicable - a.applicable) || (b.discount - a.discount));
    res.json({ success: true, best: out.find(o => o.applicable) || null, coupons: out.slice(0, 5) });
  } catch (e) { console.error('[express.bestCoupon]', e); res.json({ success: true, best: null, coupons: [] }); }
};

// ── Rating: delivery stars + per-item "fresh?"; unfresh items earn an automatic wallet credit (once per order) ──
exports.rateOrder = async (req, res) => {
  try {
    const order = await ExpressOrder.findOne({ _id: req.params.orderId, buyer: req.user._id });
    if (!order) return fail(res, 404, 'Order not found');
    if (order.orderStatus !== 'delivered') return fail(res, 400, 'You can rate an order once it is delivered.');
    if (order.rating?.at) return fail(res, 409, 'You have already rated this order.');
    const delivery = Math.min(5, Math.max(1, Number(req.body.delivery) || 0)) || null;
    const items = (Array.isArray(req.body.items) ? req.body.items : []).filter(i => i && i.product).map(i => ({ product: i.product, fresh: !!i.fresh }));
    const bad = new Set(items.filter(i => !i.fresh).map(i => String(i.product)));
    const value = order.items.filter(i => i.status !== 'declined' && bad.has(String(i.product))).reduce((s, i) => s + (i.lineTotal || 0), 0);
    const credit = Math.round(Math.min(GOODWILL_MAX, value * GOODWILL_PCT / 100));
    if (credit > 0) await walletSvc.credit(req.user._id, credit, 'goodwill_credit', { orderId: order.orderId, orderRef: order._id, note: 'Freshness feedback' });
    order.rating = { delivery, items, comment: String(req.body.comment || '').slice(0, 500), creditGiven: credit, at: new Date() };
    await order.save();
    res.json({ success: true, creditGiven: credit });
  } catch (e) { console.error('[express.rateOrder]', e); fail(res, 500, 'Could not save rating'); }
};

// ── Saved lists / weekly basket ──
const cleanItems = (arr) => (Array.isArray(arr) ? arr : []).filter(i => i && i.product).slice(0, 80).map(i => ({ product: i.product, name: String(i.name || '').slice(0, 120), unit: i.unit, quantity: Math.max(0.1, Number(i.quantity) || 1) }));
exports.getLists = async (req, res) => res.json({ success: true, lists: await ExpressList.find({ user: req.user._id }).sort({ updatedAt: -1 }).lean() });
exports.saveList = async (req, res) => {
  try {
    const b = req.body || {};
    const name = String(b.name || '').trim().slice(0, 60);
    if (!name) return fail(res, 400, 'Give the list a name');
    const patch = { name, store: b.store || null, items: cleanItems(b.items) };
    if (b.reminder) patch.reminder = { enabled: !!b.reminder.enabled, dayOfWeek: Math.min(6, Math.max(0, Number(b.reminder.dayOfWeek) || 0)), hour: Math.min(23, Math.max(0, Number(b.reminder.hour) || 7)) };
    const list = req.params.id
      ? await ExpressList.findOneAndUpdate({ _id: req.params.id, user: req.user._id }, { $set: patch }, { new: true })
      : await ExpressList.create({ user: req.user._id, ...patch });
    if (!list) return fail(res, 404, 'List not found');
    res.json({ success: true, list });
  } catch (e) { fail(res, 500, 'Could not save list'); }
};
exports.deleteList = async (req, res) => { await ExpressList.deleteOne({ _id: req.params.id, user: req.user._id }); res.json({ success: true }); };
exports.listToCart = async (req, res) => {
  try {
    const l = await ExpressList.findOne({ _id: req.params.id, user: req.user._id }).lean();
    if (!l) return fail(res, 404, 'List not found');
    const storeId = req.body.storeId || l.store;
    if (!storeId) return fail(res, 400, 'storeId is required');
    const added = [], skipped = [];
    for (const it of l.items) { const r = await addOne(req, storeId, it.product, it.quantity); (r.ok ? added : skipped).push(r.ok ? it.name : `${it.name} — ${r.message || 'unavailable'}`); }
    res.json({ success: true, added, skipped });
  } catch (e) { fail(res, 500, 'Could not add list'); }
};
// Timer: once per week per list at the chosen IST hour, send a WhatsApp nudge (never auto-orders/charges).
exports.sweepListReminders = async () => {
  try {
    const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
    const today = ist.toISOString().slice(0, 10), dow = ist.getUTCDay(), hr = ist.getUTCHours();
    const due = await ExpressList.find({ 'reminder.enabled': true, 'reminder.dayOfWeek': dow, 'reminder.hour': { $lte: hr }, 'reminder.lastSentOn': { $ne: today } }).limit(200).populate('user', 'name phone').lean();
    const { sendMetaWhatsApp } = require('../utils/sendWhatsApp');
    for (const l of due) {
      if (l.user?.phone) await sendMetaWhatsApp(l.user.phone, `Time for your "${l.name}" list${l.user.name ? ', ' + l.user.name : ''}! Add it to your cart in one tap: https://www.eptomart.com/express`).catch(() => {});
      await ExpressList.updateOne({ _id: l._id }, { $set: { 'reminder.lastSentOn': today } });
    }
  } catch (e) { console.error('[express.sweepListReminders]', e.message); }
};
