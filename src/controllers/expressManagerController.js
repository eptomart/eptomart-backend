// ============================================
// EPTOMART EXPRESS — Store Manager Operations Controller
// Everything a logged-in Store Manager can do, scoped strictly to their own
// store (req.manager.store — never trusts a storeId from the request body
// for anything that would leak or modify another store's data). Covers
// spec sections 7, 11, 12, 13, 14, 15: order fulfilment, product/store
// ON/OFF toggles, inventory view + requests, delivery expense recording.
// ============================================
const ExpressStore            = require('../models/ExpressStore');
const ExpressStoreProduct     = require('../models/ExpressStoreProduct');
const ExpressOrder            = require('../models/ExpressOrder');
const ExpressInventoryRequest = require('../models/ExpressInventoryRequest');
const ExpressAuditLog         = require('../models/ExpressAuditLog');
const ExpressStockLog         = require('../models/ExpressStockLog');
const ExpressMarginConfig     = require('../models/ExpressMarginConfig');
const { computeSellingPrice } = require('../services/expressPricingService');
const customerCtrl = require('./expressCustomerController');
const { notifyExpressBuyer, notifyExpressStoreTeam } = customerCtrl;
const refundSvc = require('../services/expressRefundService');
const Razorpay = require('razorpay');
const wallet = require('../services/expressWalletService');

const fail = (res, status, message) => res.status(status).json({ success: false, message });

async function getMarginConfig() {
  let config = await ExpressMarginConfig.findOne({ key: 'default' });
  if (!config) config = await ExpressMarginConfig.create({ key: 'default' });
  return config;
}

async function logAudit({ actorName, action, store, meta = {} }) {
  try {
    await ExpressAuditLog.create({ actorType: 'store_manager', actorName, action, store, meta });
  } catch (_) { /* never let audit logging break the main request */ }
}

// ── Dashboard ────────────────────────────────────────────────────────────

const getDashboard = async (req, res) => {
  try {
    const storeId = req.manager.store;
    const today = new Date(); today.setHours(0, 0, 0, 0);

    const [pendingOrders, todayOrders, deliveredToday, lowStockCount] = await Promise.all([
      ExpressOrder.countDocuments({ store: storeId, orderStatus: { $in: ['confirmed', 'preparing', 'packed', 'out_for_delivery'] } }),
      ExpressOrder.countDocuments({ store: storeId, createdAt: { $gte: today }, paymentStatus: 'paid' }),
      ExpressOrder.countDocuments({ store: storeId, orderStatus: 'delivered', updatedAt: { $gte: today } }),
      ExpressStoreProduct.countDocuments({ store: storeId, stockQty: { $lt: 5 } }),
    ]);

    res.json({ success: true, stats: { pendingOrders, todayOrders, deliveredToday, lowStockCount } });
  } catch (err) {
    console.error('[expressManager.getDashboard]', err);
    fail(res, 500, 'Failed to load dashboard');
  }
};

// ── Store toggle (section 12) ────────────────────────────────────────────

const getMyStore = async (req, res) => {
  try {
    const store = await ExpressStore.findById(req.manager.store).lean();
    if (!store) return fail(res, 404, 'Store not found');
    res.json({ success: true, store });
  } catch (err) {
    console.error('[expressManager.getMyStore]', err);
    fail(res, 500, 'Failed to load store');
  }
};

const toggleMyStore = async (req, res) => {
  try {
    const store = await ExpressStore.findById(req.manager.store);
    if (!store) return fail(res, 404, 'Store not found');
    store.isActive = !store.isActive;
    store.lastStatusChange = { by: 'store_manager', byName: req.manager.name, at: new Date() };
    await store.save();
    await logAudit({ actorName: req.manager.name, action: store.isActive ? 'store.activate' : 'store.deactivate', store: store._id });
    res.json({ success: true, store });
  } catch (err) {
    console.error('[expressManager.toggleMyStore]', err);
    fail(res, 500, 'Failed to update store status');
  }
};

// ── Product availability (section 11) ────────────────────────────────────

const listMyStoreProducts = async (req, res) => {
  try {
    const storeProducts = await ExpressStoreProduct.find({ store: req.manager.store })
      .populate({ path: 'product', populate: { path: 'koyambeduProduct', select: 'name description images category' } })
      .sort({ createdAt: -1 })
      .lean();
    res.json({ success: true, storeProducts });
  } catch (err) {
    console.error('[expressManager.listMyStoreProducts]', err);
    fail(res, 500, 'Failed to load products');
  }
};

// Printable "PLU cheat sheet" for the manager's own store — same
// name/unit/plu/price shape and price computation the POS terminal itself
// uses (priceOverride, else the margin engine), so the printed sheet always
// matches what POS staff see on screen.
const listMyStoreProductsForPrint = async (req, res) => {
  try {
    const marginConfig = await getMarginConfig();
    const storeProducts = await ExpressStoreProduct.find({ store: req.manager.store })
      .populate({ path: 'product', populate: { path: 'koyambeduProduct', select: 'name nameTamil' } })
      .lean();
    const products = storeProducts
      .filter(sp => sp.product?.koyambeduProduct)
      .map(sp => ({
        name: sp.product.koyambeduProduct.name,
        nameTamil: sp.product.koyambeduProduct.nameTamil || '',
        unit: sp.product.unit,
        plu: sp.pluOverride ?? sp.product.plu ?? null,
        price: sp.priceOverride ?? computeSellingPrice(sp.product, marginConfig, 1).sellingPricePerUnit,
      }));
    res.json({ success: true, products });
  } catch (err) {
    console.error('[expressManager.listMyStoreProductsForPrint]', err);
    fail(res, 500, 'Failed to load print list');
  }
};

const toggleProductAvailability = async (req, res) => {
  try {
    const { storeProductId } = req.params;
    const sp = await ExpressStoreProduct.findOne({ _id: storeProductId, store: req.manager.store })
      .populate({ path: 'product', populate: { path: 'koyambeduProduct', select: 'name' } });
    if (!sp) return fail(res, 404, 'Product not found at your store');

    sp.isAvailable = !sp.isAvailable;
    sp.lastToggle = { isAvailable: sp.isAvailable, byName: req.manager.name, at: new Date() };
    await sp.save();

    await logAudit({
      actorName: req.manager.name, action: sp.isAvailable ? 'product.enable' : 'product.disable',
      store: req.manager.store, meta: { productId: sp.product?._id, productName: sp.product?.koyambeduProduct?.name },
    });
    res.json({ success: true, storeProduct: sp });
  } catch (err) {
    console.error('[expressManager.toggleProductAvailability]', err);
    fail(res, 500, 'Failed to update product availability');
  }
};

// Report a loss (wastage/spoilage/damage) for a product at this manager's
// store — atomically deducts stock (floored at 0 so a mis-entered qty larger
// than what's on hand can't drive it negative) and writes an ExpressStockLog
// entry the admin's finance dashboard reads to factor loss value into P&L.
const recordLoss = async (req, res) => {
  try {
    const { storeProductId } = req.params;
    const { qty, reason } = req.body;
    const lossQty = Number(qty);
    if (!Number.isFinite(lossQty) || lossQty <= 0) return fail(res, 400, 'qty must be a positive number');
    if (!reason || !reason.trim()) return fail(res, 400, 'A reason is required for a loss entry');

    const sp = await ExpressStoreProduct.findOne({ _id: storeProductId, store: req.manager.store })
      .populate({ path: 'product', populate: { path: 'koyambeduProduct', select: 'name' } });
    if (!sp) return fail(res, 404, 'Product not found at your store');

    const previousQty = sp.stockQty;
    const actualLoss = Math.min(lossQty, previousQty); // never go below 0
    sp.stockQty = Math.max(0, previousQty - lossQty);
    await sp.save();

    await ExpressStockLog.create({
      store: req.manager.store, product: sp.product?._id, type: 'loss',
      qty: actualLoss, previousQty, newQty: sp.stockQty,
      reason: reason.trim(), actorType: 'store_manager', actorName: req.manager.name,
    });
    await logAudit({
      actorName: req.manager.name, action: 'stock.loss', store: req.manager.store,
      meta: { productId: sp.product?._id, productName: sp.product?.koyambeduProduct?.name, qty: actualLoss, reason: reason.trim() },
    });

    res.json({ success: true, storeProduct: sp });
  } catch (err) {
    console.error('[expressManager.recordLoss]', err);
    fail(res, 500, 'Failed to record loss');
  }
};

// This manager's own loss/addition history, for their own visibility into
// what's been reported at their store.
const listMyStockLogs = async (req, res) => {
  try {
    const logs = await ExpressStockLog.find({ store: req.manager.store })
      .populate({ path: 'product', populate: { path: 'koyambeduProduct', select: 'name' } })
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();
    res.json({ success: true, logs });
  } catch (err) {
    console.error('[expressManager.listMyStockLogs]', err);
    fail(res, 500, 'Failed to load stock report');
  }
};

// Stock additions admin has credited to this store that the manager hasn't
// yet confirmed physically receiving/counting. Purely a confirmation step —
// the stock is already live in ExpressStoreProduct.stockQty the moment
// admin adds it (unchanged behavior); this just lets the manager mark
// "yes, I've checked this delivery against what's shown" for their own
// records, at any time, with no deadline.
const listPendingAcknowledgements = async (req, res) => {
  try {
    const logs = await ExpressStockLog.find({
      store: req.manager.store, type: 'addition', actorType: 'admin', acknowledged: false,
    })
      .populate({ path: 'product', populate: { path: 'koyambeduProduct', select: 'name' } })
      .sort({ createdAt: -1 })
      .lean();
    res.json({ success: true, logs });
  } catch (err) {
    console.error('[expressManager.listPendingAcknowledgements]', err);
    fail(res, 500, 'Failed to load pending stock');
  }
};

const acknowledgeStock = async (req, res) => {
  try {
    const { logId } = req.params;
    const log = await ExpressStockLog.findOneAndUpdate(
      { _id: logId, store: req.manager.store, type: 'addition', actorType: 'admin' },
      { acknowledged: true, acknowledgedBy: req.manager._id, acknowledgedByName: req.manager.name, acknowledgedAt: new Date() },
      { new: true }
    );
    if (!log) return fail(res, 404, 'Stock entry not found at your store');
    await logAudit({
      actorName: req.manager.name, action: 'stock.acknowledge', store: req.manager.store,
      meta: { logId, productId: log.product },
    });
    res.json({ success: true, log });
  } catch (err) {
    console.error('[expressManager.acknowledgeStock]', err);
    fail(res, 500, 'Failed to acknowledge stock');
  }
};

// ── Inventory requests (section 5) ───────────────────────────────────────

const listMyInventoryRequests = async (req, res) => {
  try {
    const requests = await ExpressInventoryRequest.find({ store: req.manager.store })
      .populate({ path: 'items.product', select: 'unit', populate: { path: 'koyambeduProduct', select: 'name' } })
      .sort({ createdAt: -1 })
      .lean();
    res.json({ success: true, requests });
  } catch (err) {
    console.error('[expressManager.listMyInventoryRequests]', err);
    fail(res, 500, 'Failed to load inventory requests');
  }
};

const createInventoryRequest = async (req, res) => {
  try {
    const { items, notes } = req.body; // items: [{ product, requestedQty }]
    if (!Array.isArray(items) || items.length === 0) return fail(res, 400, 'At least one item is required');

    const request = await ExpressInventoryRequest.create({
      store: req.manager.store,
      requestedByName: req.manager.name,
      requestedBy: req.manager._id,
      items,
      notes,
    });
    res.status(201).json({ success: true, request });
  } catch (err) {
    console.error('[expressManager.createInventoryRequest]', err);
    fail(res, 500, 'Failed to submit inventory request');
  }
};

// ── Orders / fulfilment (sections 13 & 14) ───────────────────────────────

const listMyOrders = async (req, res) => {
  try {
    // Store-level: ALWAYS this store's orders (store id comes from the session,
    // never the client), paid orders by default; same filters as the admin view.
    const out = await require('../utils/expressOrderQuery').searchOrders(req.query, { store: req.manager.store, defaultPayment: 'paid' });
    res.json({ success: true, ...out });
  } catch (err) {
    console.error('[expressManager.listMyOrders]', err);
    fail(res, 500, 'Failed to load orders');
  }
};

const exportMyOrders = async (req, res) => {
  try {
    const csv = await require('../utils/expressOrderQuery').ordersCsv(req.query, { store: req.manager.store, defaultPayment: 'paid' });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="store-orders-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send('\uFEFF' + csv);
  } catch (err) {
    console.error('[expressManager.exportMyOrders]', err);
    fail(res, 500, 'Failed to export orders');
  }
};

const FULFILMENT_STEPS = ['confirmed', 'preparing', 'packed', 'out_for_delivery', 'delivered'];


// Rider details captured when an order goes out for delivery (name required, 10-digit phone optional).
function applyRider(order, body, actorName) {
  const name = String(body?.riderName || '').trim().slice(0, 60);
  const phone = String(body?.riderPhone || '').replace(/\D/g, '').slice(-10);
  if (!name && !phone) return null;
  if (phone && phone.length !== 10) return 'Rider phone must be a 10-digit mobile number';
  order.rider = { name: name || order.rider?.name, phone: phone || order.rider?.phone, assignedBy: actorName, assignedAt: new Date() };
  return null;
}

const updateOrderStatus = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { status, note } = req.body;
    if (!FULFILMENT_STEPS.includes(status)) return fail(res, 400, 'Invalid status');

    const order = await ExpressOrder.findOne({ _id: orderId, store: req.manager.store });
    if (!order) return fail(res, 404, 'Order not found');
    if (order.orderStatus === 'cancelled') return fail(res, 400, 'Order was cancelled');

    // Fulfilment only moves forward — a manager can't accidentally (or
    // otherwise) send an order backward through the timeline, e.g.
    // "delivered" back to "confirmed".
    const currentIdx = FULFILMENT_STEPS.indexOf(order.orderStatus);
    const nextIdx = FULFILMENT_STEPS.indexOf(status);
    if (currentIdx !== -1 && nextIdx <= currentIdx) {
      return fail(res, 400, `Order is already at "${order.orderStatus}" or further along`);
    }

    if (status === 'out_for_delivery') { const rerr = applyRider(order, req.body, req.manager.name); if (rerr) return fail(res, 400, rerr); }
    order.orderStatus = status;
    const riderNote = status === 'out_for_delivery' && order.rider?.name ? ` — rider ${order.rider.name}${order.rider.phone ? ` (${order.rider.phone})` : ''}` : '';
    order.timeline.push({ status, note: note || `Marked ${status.replace(/_/g, ' ')} by ${req.manager.name} (${req.managerRole || 'owner'})${riderNote}` });
    await order.save();
    notifyExpressBuyer(order, status).catch(() => {});
    notifyExpressStoreTeam(order, status).catch(() => {});

    res.json({ success: true, order });
  } catch (err) {
    console.error('[expressManager.updateOrderStatus]', err);
    fail(res, 500, 'Failed to update order status');
  }
};

const recordDeliveryExpense = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { partner, amount } = req.body;
    if (amount == null) return fail(res, 400, 'amount is required');

    const order = await ExpressOrder.findOneAndUpdate(
      { _id: orderId, store: req.manager.store },
      { deliveryExpense: { partner, amount, recordedByName: req.manager.name, recordedAt: new Date() } },
      { new: true }
    );
    if (!order) return fail(res, 404, 'Order not found');
    res.json({ success: true, order });
  } catch (err) {
    console.error('[expressManager.recordDeliveryExpense]', err);
    fail(res, 500, 'Failed to record delivery expense');
  }
};

// ── Decline items (e.g. out of stock) + refund ───────────────────────────
// What the customer will get back, before the store confirms.
const previewDecline = async (req, res) => {
  try {
    const order = await ExpressOrder.findOne({ _id: req.params.orderId, store: req.manager.store });
    if (!order) return fail(res, 404, 'Order not found');
    const ids = String(req.query.itemIds || '').split(',').filter(Boolean);
    const c = refundSvc.computeRefund(order, ids);
    const walletPaid = order.pricing.walletApplied || 0;
    const cardPaid = Math.round(((order.pricing.total || 0) - walletPaid) * 100) / 100;
    res.json({
      success: true, amount: c.amount, fullDecline: c.fullDecline, refundPreference: order.refundPreference,
      paidByWallet: walletPaid, paidByCard: cardPaid, isDemo: !!order.isDemoOrder,
      items: c.perLine.map(l => ({ _id: l.item._id, name: l.item.name, refund: l.refund })),
      note: c.fullDecline ? 'All items declined — the order will be cancelled and delivery + platform fees refunded too.' : null,
    });
  } catch (err) { fail(res, 500, 'Failed to preview refund'); }
};

const declineOrderItems = async (req, res) => {
  try {
    const order = await ExpressOrder.findOne({ _id: req.params.orderId, store: req.manager.store });
    if (!order) return fail(res, 404, 'Order not found');
    const razorpay = (!order.isDemoOrder && process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET)
      ? new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET }) : null;
    const actor = `${req.manager.name}${req.managerRole && req.managerRole !== 'owner' ? ` (${req.managerRole})` : ''}`;
    const result = await refundSvc.declineItems(order, {
      itemIds: req.body.itemIds, code: req.body.code, reason: req.body.reason, actorName: actor, razorpay,
    });
    logAudit({ actorName: req.manager.name, action: 'order.decline-items', store: req.manager.store, meta: { orderId: order.orderId, items: result.itemNames, amount: result.amount, toWallet: result.toWallet, toSource: result.toSource } });
    customerCtrl.notifyExpressItemDeclined(order, result, req.manager.name).catch(() => {});
    res.json({ success: true, order, refund: result });
  } catch (err) {
    if (err.statusCode) return fail(res, err.statusCode, err.message);
    console.error('[expressManager.declineOrderItems]', err);
    fail(res, 500, 'Failed to decline items');
  }
};

module.exports = {
  exportMyOrders, previewDecline, declineOrderItems,
  getDashboard, getMyStore, toggleMyStore,
  listMyStoreProducts, listMyStoreProductsForPrint, toggleProductAvailability,
  recordLoss, listMyStockLogs,
  listPendingAcknowledgements, acknowledgeStock,
  listMyInventoryRequests, createInventoryRequest,
  listMyOrders, updateOrderStatus, recordDeliveryExpense,
};
