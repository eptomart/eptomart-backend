// ============================================
// EPTOMART EXPRESS — Customer-Facing Controller (Phase 2)
// Nearest-active-store detection, per-store catalogue with computed
// selling prices, and cart CRUD with the 12kg large-order rule. No
// checkout/payment yet — that's a later phase once the POS/fulfilment
// side exists. Fully isolated from every other vertical's controllers.
// ============================================
const crypto       = require('crypto');
const Razorpay     = require('razorpay');
const walletSvc    = require('../services/expressWalletService');
const ExpressStore        = require('../models/ExpressStore');
const ExpressProduct      = require('../models/ExpressProduct');
const ExpressStoreProduct = require('../models/ExpressStoreProduct');
const ExpressMarginConfig = require('../models/ExpressMarginConfig');
const ExpressCart         = require('../models/ExpressCart');
const ExpressOrder        = require('../models/ExpressOrder');
const ExpressOnlineListing = require('../models/ExpressOnlineListing');
const ExpressBanner       = require('../models/ExpressBanner');
const ExpressHoldWaitlist = require('../models/ExpressHoldWaitlist');
const EptoFreshCoupon     = require('../models/EptoFreshCoupon');
const { forUser } = require('../utils/couponUser');
const { computeSellingPrice, toKgEquivalent, distanceKm, computeDeliveryFee, computeDistanceSurcharge, computeDeliveryEta, minOrderForDistance, slotAlreadyStarted, roundRupee } = require('../services/expressPricingService');
const { sendTemplateWhatsApp, sendMetaWhatsApp } = require('../utils/sendWhatsApp');

const fail = (res, status, message) => res.status(status).json({ success: false, message });

/**
 * Validate + price a coupon against a subtotal — same universal-coupon model
 * (EptoFreshCoupon) and rules /api/coupon/validate uses, applied inline here
 * so priceCart below can fold the discount into the total it returns.
 * Never throws — an invalid/expired code is silently ignored (0 discount)
 * so a stale code left over from a previous session can't block checkout.
 */
const applyCoupon = async (couponCode, subtotal, userId) => {
  if (!couponCode) return { couponDiscount: 0, appliedCode: null };
  const coupon = await EptoFreshCoupon.findOne({
    code: String(couponCode).toUpperCase().trim(),
    isActive: true,
    requestStatus: { $in: ['admin_created', 'approved'] },
    validFrom: { $lte: new Date() },
    validTo:   { $gte: new Date() },
    assignedUser: forUser(userId),
  });
  const platformOk = !coupon || !coupon.platformRestriction || ['all', 'express'].includes(coupon.platformRestriction);
  if (!coupon || !platformOk || coupon.usedCount >= coupon.maxUsage || subtotal < coupon.minOrderValue) {
    return { couponDiscount: 0, appliedCode: null };
  }
  // First-order-only (welcome) coupon: void if this customer already has a real Express order
  if (coupon.firstOrderOnly && userId && await ExpressOrder.exists({ buyer: userId, orderStatus: { $nin: ['cancelled', 'payment_pending'] } })) {
    return { couponDiscount: 0, appliedCode: null };
  }
  let discount = coupon.discountType === 'flat'
    ? Math.min(coupon.discountValue, subtotal)
    : (subtotal * coupon.discountValue) / 100;
  if (coupon.discountType === 'percent' && coupon.maxDiscount) discount = Math.min(discount, coupon.maxDiscount);
  return { couponDiscount: parseFloat(discount.toFixed(2)), appliedCode: coupon.code };
};

const getRazorpay = () => {
  if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) return null;
  return new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
};
const genOrderId = () => 'EX-' + crypto.randomBytes(4).toString('hex').toUpperCase();

async function getMarginConfig() {
  // Read on every cart / catalogue call but changed rarely → cached for 15 s (never mutated here)
  return require('../utils/ttlCache').memo('express:margin-config', 15000, async () => {
    let config = await ExpressMarginConfig.findOne({ key: 'default' });
    if (!config) config = await ExpressMarginConfig.create({ key: 'default' });
    return config;
  });
}

// Resolves the minimum-order delivery fee rule for a specific store,
// falling back to the global ExpressMarginConfig's values only for stores
// that predate the per-store deliveryFeeConfig field (so a .lean() read
// with no deliveryFeeConfig in the DB document doesn't silently charge ₹0).
function resolveDeliveryFeeConfig(store, config) {
  return {
    minOrderForFreeDelivery: store?.deliveryFeeConfig?.minOrderForFreeDelivery ?? config.minOrderForFreeDelivery ?? 0,
    deliveryFeeBelowMinimum: store?.deliveryFeeConfig?.deliveryFeeBelowMinimum ?? config.deliveryFeeBelowMinimum ?? 0,
    // Per-store hard delivery-range cutoff — null/undefined (not yet
    // configured for this store) falls back to the global default.
    maxDeliveryDistanceKm: store?.deliveryFeeConfig?.maxDeliveryDistanceKm ?? config.maxDeliveryDistanceKm ?? 12,
    // Distance surcharge tiering — see computeDistanceSurcharge. Every
    // field here defaults to "surcharge disabled" so a store an admin
    // hasn't touched never silently starts charging extra for distance.
    freeDeliveryDistanceKm: store?.deliveryFeeConfig?.freeDeliveryDistanceKm ?? 0,
    distanceStepKm: store?.deliveryFeeConfig?.distanceStepKm ?? 1,
    distanceChargePerStep: store?.deliveryFeeConfig?.distanceChargePerStep ?? 0,
  };
}

// A customer hit the checkout gate because their store is on hold — log
// (or bump) their interest so Admin has a call-back list the moment the
// store reopens, instead of that demand just silently disappearing.
// One row per store+user: repeat attempts just bump the counter and
// refresh the cart snapshot/timestamp rather than spamming new rows.
async function recordHoldInterest(storeId, userId, cart, deliveryAddress) {
  try {
    const cartSummary = (cart.items || []).map(i => ({ name: i.name, unit: i.unit, quantity: i.quantity }));
    const estimatedTotal = (cart.items || []).reduce((sum, i) => sum + (Number(i.price) || 0) * (Number(i.quantity) || 0), 0);
    await ExpressHoldWaitlist.findOneAndUpdate(
      { store: storeId, user: userId },
      {
        $set: {
          name: deliveryAddress?.name || '',
          phone: deliveryAddress?.phone || '',
          cartSummary,
          estimatedTotal: roundRupee(estimatedTotal),
          lastAttemptAt: new Date(),
          calledBack: false, // a fresh attempt means they're still waiting — un-tick any earlier call-back
          calledBackAt: null,
        },
        $inc: { attempts: 1 },
        $setOnInsert: { store: storeId, user: userId },
      },
      { upsert: true, new: true }
    );
  } catch (err) {
    // Never let waitlist logging break the actual checkout-gate response.
    console.error('[express.recordHoldInterest]', err);
  }
}

// Order-status WhatsApp notification to the buyer — mirrors Koyambedu
// Daily's own _notifyBuyer/waSend pattern exactly (same Meta WhatsApp
// template env var, same {name, orderId, status, detail} shape) so the
// customer experience is identical across verticals. order.deliveryAddress
// already carries name/phone captured at checkout, so no extra User lookup
// is needed here (unlike Koyambedu, which looks up buyer.phone from User).
const EXPRESS_STATUS_MESSAGES = {
  placed:            ['Order Received 🧾',        (o) => `We have received your payment for Eptomart Express order #${o.orderId}. The store will confirm it shortly.`],
  confirmed:         ['Order Confirmed ✅',       (o) => `Your Eptomart Express order #${o.orderId} is confirmed and being prepared.`],
  preparing:         ['Being Prepared 📦',        (o) => `Order #${o.orderId} is being picked and packed at the store.`],
  packed:            ['Packed & Ready 🛍️',       (o) => `Order #${o.orderId} is packed and will leave for delivery shortly.`],
  out_for_delivery:  ['On the Way 🚚',            (o) => `Order #${o.orderId} is out for delivery${o.rider?.name ? ` with ${o.rider.name}${o.rider.phone ? ` (${o.rider.phone})` : ''}` : ''}.`],
  delivered:         ['Delivered! 🎉',            (o) => `Order #${o.orderId} has been delivered. Thank you for shopping with Eptomart Express! Please rate your order in the app.`],
  cancelled:         ['Order Cancelled ❌',       (o) => `Order #${o.orderId} was cancelled.${o.cancelReason ? ` Reason: ${o.cancelReason}` : ''}`],
};
// Items awaiting / denied super-admin approval are not live for customers.
const NOT_LIVE = ['pending', 'rejected'];
const LIVE_FILTER = { 'approval.status': { $nin: NOT_LIVE } };

async function notifyExpressBuyer(order, status) {
  try {
    const phone = order.deliveryAddress?.phone;
    if (!phone) return;
    const tpl = process.env.META_WHATSAPP_STATUS_TEMPLATE;
    if (!tpl) return;
    const [label, detailFn] = EXPRESS_STATUS_MESSAGES[status] || [status, () => ''];
    const params = [order.deliveryAddress?.name || 'Customer', order.orderId, label, detailFn(order)];
    const r = await sendTemplateWhatsApp(phone, tpl, [
      { type: 'body', parameters: params.map(t => ({ type: 'text', text: String(t) })) },
    ]);
    if (!r.success) console.warn('[Express WA] Failed to notify', phone, r.error);
  } catch (err) {
    console.error('[express.notifyExpressBuyer]', err.message);
  }
}

// New-order alert to the Express admin's WhatsApp. Sent when payment is
// confirmed (i.e. a real, paid order — not just a cart or pending checkout).
// Number is EXPRESS_ADMIN_WHATSAPP (digits, env) and defaults to the owner's
// number. Uses the same approved status template as customer updates (so it
// can reach the admin even outside Meta's 24h window); if no template is
// configured it falls back to free text, which only arrives if the admin has
// messaged the business number in the last 24h.
const EXPRESS_ADMIN_WHATSAPP_DEFAULT = '9500050027';
// Exact pin the customer dropped, as plain coordinates (e.g. "13.082700, 80.270700") — shown/sent instead of a map link
// Chosen delivery slot as text for alerts (e.g. "2026-12-29 · 4:00 PM - 6:00 PM")
const slotLine = (order) => { const sl = order?.deliverySlot || {}; return [sl.date, sl.label].filter(Boolean).join(' · '); };
const pinCoords = (order) => { const a = order?.deliveryAddress || {}; const lat = Number(a.lat), lng = Number(a.lng); return Number.isFinite(lat) && Number.isFinite(lng) && (lat || lng) ? `${lat.toFixed(6)}, ${lng.toFixed(6)}` : null; };
// Staff (store owners/managers + admins with Express access) get an in-app / web-push alert — only for NEW orders and
// for reminders about orders nobody has confirmed yet. (WhatsApp to staff is off unless EXPRESS_WA_ALERTS=on.)
async function staffUserIds(storeId) {
  const User = require('../models/User');
  const ExpressStoreManager = require('../models/ExpressStoreManager');
  const [mgrs, admins] = await Promise.all([
    ExpressStoreManager.find({ store: storeId, isActive: true, role: { $in: ['owner', 'manager'] }, user: { $ne: null } }).select('user').lean(),
    User.find({ $or: [{ role: 'superAdmin' }, { role: 'admin', 'permissions.express': true }] }).select('_id').lean(),
  ]);
  return [...new Set([...mgrs.map(m => String(m.user)), ...admins.map(a => String(a._id))])];
}
async function pushStaff(order, title, body, tag) {
  try {
    const { notifyUser } = require('../utils/pushNotification');
    const ids = await staffUserIds(order.store);
    await Promise.all(ids.map(id => notifyUser(id, { title, body, url: '/express/owner', tag: tag || `express-${order.orderId}` })));
  } catch (e) { console.warn('[express.pushStaff]', e.message); }
}
const WA_STAFF_ON = () => String(process.env.EXPRESS_WA_ALERTS || '').toLowerCase() === 'on';

async function notifyExpressAdminNewOrder(order) {
  try {
    if (order.isDemoOrder) return; // demo-account test orders are not real orders
    if (order.pricing?.total != null) pushStaff(order, 'New Express order 🔔', `#${order.orderId} · ₹${order.pricing.total} — please confirm it`, `express-new-${order.orderId}`);
    if (!WA_STAFF_ON()) return;
    const adminPhone = process.env.EXPRESS_ADMIN_WHATSAPP || EXPRESS_ADMIN_WHATSAPP_DEFAULT;
    const store = await ExpressStore.findById(order.store).select('name').lean();
    const items = (order.items || []).map(i => `${i.name} x${i.quantity}${i.unit ? ' ' + i.unit : ''}`).join(', ');
    const slot = order.deliverySlot?.label ? ` | Slot: ${order.deliverySlot.label}` : '';
    const detail = `Store: ${store?.name || '—'} | Customer: ${order.deliveryAddress?.name || '—'} (${order.deliveryAddress?.phone || '—'}) | Total: Rs.${order.pricing?.total} | Items: ${items}${slot}${pinCoords(order) ? ` | Pin: ${pinCoords(order)}` : ''}`
      .replace(/[\n\t]+/g, ' ').slice(0, 900);

    const tpl = process.env.META_WHATSAPP_STATUS_TEMPLATE;
    let r;
    if (tpl) {
      r = await sendTemplateWhatsApp(adminPhone, tpl, [
        { type: 'body', parameters: ['Admin', order.orderId, 'New Express Order 🔔', detail].map(t => ({ type: 'text', text: String(t) })) },
      ]);
    }
    if (!r || !r.success) {
      r = await sendMetaWhatsApp(adminPhone,
        `🔔 *New Eptomart Express order #${order.orderId}*\n${detail.split(' | ').join('\n')}`);
    }
    if (!r.success) console.warn('[Express WA] Admin new-order alert failed:', r.error);
  } catch (err) {
    console.error('[express.notifyExpressAdminNewOrder]', err.message);
  }
}


// Store-team WhatsApp alerts: every order event at a store goes to the numbers
// the store owner added (Store → Team & Alerts), the same way Koyambedu Daily
// pings its team. Same approved status template as buyer/admin messages, with
// a free-text fallback. Never throws — notification failure must not break an
// order action.
const TEAM_LABELS = {
  new: 'New Order 🔔', confirmed: 'Order Confirmed ✅', preparing: 'Being Prepared 📦', packed: 'Packed & Ready 🛍️',
  out_for_delivery: 'Out for Delivery 🚚', delivered: 'Delivered 🎉', cancelled: 'Order Cancelled ❌',
  declined: 'Item Declined ⚠️',
};
async function notifyExpressStoreTeam(order, event) {
  try {
    if (!order || order.isDemoOrder) return;
    // Staff only need to hear about NEW orders (handled by the push above) — not every status change.
    if (!WA_STAFF_ON() || event !== 'new') return;
    const store = await ExpressStore.findById(order.store).select('name notifyPhones').lean();
    // The numbers the owner added under Team & Alerts PLUS the store's own owner/manager login numbers, so an owner who never
    // filled in the alert list still hears about every new order.
    let staffPhones = [];
    try { staffPhones = (await require('../models/ExpressStoreManager').find({ store: order.store, isActive: true, role: { $in: ['owner', 'manager'] } }).select('phone').lean()).map(m => m.phone); } catch { /* alert list still works */ }
    const phones = [...new Set([...(store?.notifyPhones || []), ...staffPhones].map(p => String(p).replace(/\D/g, '').slice(-10)).filter(p => p.length === 10))];
    if (!phones.length) { console.warn('[Express WA] No alert numbers for store', String(order.store)); return; }
    const label = TEAM_LABELS[event] || event;
    const items = (order.items || []).map(i => `${i.name} x${i.quantity}${i.unit ? ' ' + i.unit : ''}`).join(', ');
    const extra = event === 'cancelled' && order.cancelReason ? ` | Reason: ${order.cancelReason}` : '';
    const detail = `Store: ${store.name} | Customer: ${order.deliveryAddress?.name || '—'} (${order.deliveryAddress?.phone || '—'}) | Total: Rs.${order.pricing?.total} | Items: ${items}${slotLine(order) ? ` | Slot: ${slotLine(order)}` : ''}${extra}${pinCoords(order) ? ` | Pin: ${pinCoords(order)}` : ''}`
      .replace(/[\n\t]+/g, ' ').slice(0, 900);
    const tpl = process.env.META_WHATSAPP_STATUS_TEMPLATE;
    for (const phone of phones) {
      let r;
      if (tpl) {
        r = await sendTemplateWhatsApp(phone, tpl, [
          { type: 'body', parameters: ['Team', order.orderId, label, detail].map(t => ({ type: 'text', text: String(t) })) },
        ]);
      }
      if (!r || !r.success) {
        r = await sendMetaWhatsApp(phone, `*${label} — #${order.orderId}*\n${detail.split(' | ').join('\n')}`);
      }
      if (!r.success) console.warn('[Express WA] Store team alert failed:', phone, r.error);
    }
  } catch (err) {
    console.error('[express.notifyExpressStoreTeam]', err.message);
  }
}


// Keep nagging staff until a paid order is confirmed (every ~10 min, max 12 times). Unpaid orders are ignored.
async function remindUnconfirmedOrders() {
  try {
    const now = Date.now();
    const orders = await ExpressOrder.find({
      paymentStatus: 'paid', orderStatus: 'placed', isDemoOrder: { $ne: true },
      createdAt: { $gte: new Date(now - 3 * 86400000), $lte: new Date(now - 3 * 60000) },
      $or: [{ confirmReminderAt: null }, { confirmReminderAt: { $lte: new Date(now - 10 * 60000) } }],
      confirmReminders: { $lt: 12 },
    }).limit(50);
    for (const o of orders) {
      o.confirmReminders = (o.confirmReminders || 0) + 1; o.confirmReminderAt = new Date();
      await o.save();
      pushStaff(o, 'Order waiting for confirmation ⏰', `#${o.orderId} · ₹${o.pricing?.total} has not been confirmed yet`, `express-remind-${o.orderId}`);
    }
  } catch (e) { console.error('[express.remindUnconfirmedOrders]', e.message); }
}

// Customer message when the store declines item(s): says what, how much, and where it went.
async function notifyExpressItemDeclined(order, result, byName) {
  try {
    const phone = order.deliveryAddress?.phone;
    const names = (result.itemNames || []).join(', ');
    const where = result.toSource > 0 && result.toWallet > 0
      ? `₹${result.toSource} to your original payment method (5-7 working days) and ₹${result.toWallet} to your Eptomart Express wallet`
      : result.toSource > 0 ? `₹${result.toSource} to your original payment method (5-7 working days)`
      : `₹${result.toWallet} to your Eptomart Express wallet${result.fallback ? ' (original-payment refund could not be processed, so it went to the wallet)' : ''}`;
    const storeOnly = result.toStoreCredit > 0 ? ` (₹${result.toStoreCredit} of this can be used only at the store you ordered from)` : '';
    const detail = `Sorry, ${names} ${result.itemNames?.length > 1 ? 'are' : 'is'} unavailable${result.fullyCancelled ? ', so your order was cancelled' : ''}. We refunded ${where}${storeOnly}.`;
    const tpl = process.env.META_WHATSAPP_STATUS_TEMPLATE;
    if (phone && tpl) {
      const params = [order.deliveryAddress?.name || 'Customer', order.orderId, result.fullyCancelled ? 'Order Cancelled ❌' : 'Item Unavailable ⚠️', detail];
      const r = await sendTemplateWhatsApp(phone, tpl, [{ type: 'body', parameters: params.map(t => ({ type: 'text', text: String(t) })) }]);
      if (!r.success) await sendMetaWhatsApp(phone, `*Order #${order.orderId}*\n${detail}`);
    } else if (phone) {
      await sendMetaWhatsApp(phone, `*Order #${order.orderId}*\n${detail}`);
    }
    // store team gets the same event
    const fake = { ...(order.toObject ? order.toObject() : order), cancelReason: `${names} declined by ${byName} — refunded ₹${result.amount}` };
    await notifyExpressStoreTeam(fake, result.fullyCancelled ? 'cancelled' : 'declined');
  } catch (err) {
    console.error('[express.notifyExpressItemDeclined]', err.message);
  }
}

// ── Public status — is Express live at all? (section 19 master switch) ──
const getStatus = async (req, res) => {
  try {
    const config = await getMarginConfig();
    res.json({ success: true, isEnabled: !!config.isEnabled });
  } catch (err) {
    console.error('[express.getStatus]', err);
    fail(res, 500, 'Failed to load Express status');
  }
};

// GET /express/banners — only banners that are isActive AND currently
// within their scheduling window (if one is set). An admin can create a
// flash-sale banner ahead of time with startAt/endAt and it will appear
// and disappear automatically with no further action needed.
const getActiveBanners = async (req, res) => {
  try {
    // Banners belong to stores: with no (valid) storeId nothing is returned.
    const storeId = String(req.query.storeId || '');
    if (!/^[a-f\d]{24}$/i.test(storeId)) return res.json({ success: true, banners: [] });
    const now = new Date();
    const banners = await ExpressBanner.find({
      isActive: true,
      $and: [
        { $or: [{ startAt: null }, { startAt: { $lte: now } }] },
        { $or: [{ endAt: null }, { endAt: { $gte: now } }] },
        { $or: [{ stores: { $exists: false } }, { stores: { $size: 0 } }, { stores: storeId }] },
      ],
    }).sort({ sortOrder: 1, createdAt: -1 }).limit(5).select('-stores').lean();
    res.json({ success: true, banners });
  } catch (err) {
    console.error('[express.getActiveBanners]', err);
    fail(res, 500, 'Failed to load banners');
  }
};

// ── Nearest active store (sections 8 & 9) ────────────────────────────────
const findNearestStore = async (req, res) => {
  try {
    const { lat, lng } = req.body;
    if (lat == null || lng == null) return fail(res, 400, 'lat and lng are required');

    const config = await getMarginConfig();
    if (!config.isEnabled) {
      return res.json({ success: true, withinRange: false, expressDisabled: true, message: 'Eptomart Express is currently unavailable.' });
    }

    const activeStores = await ExpressStore.find({ isActive: true, isArchived: false, onlineShopEnabled: true }).lean();

    if (activeStores.length === 0) {
      return res.json({ success: true, withinRange: false, message: 'No Eptomart Express stores are currently active.', redirectTo: 'koyambedu' });
    }

    const withDistance = activeStores.map(s => ({
      store: s,
      distanceKm: distanceKm({ lat: Number(lat), lng: Number(lng) }, s.location),
      rangeKm: s.deliveryFeeConfig?.maxDeliveryDistanceKm ?? config.maxDeliveryDistanceKm ?? 12,   // each store's own delivery range
    })).sort((a, b) => a.distanceKm - b.distanceKm);

    // nearest store that actually delivers to this customer (inside ITS range); else report the nearest overall
    const nearest = withDistance.find(w => w.distanceKm <= w.rangeKm) || withDistance[0];
    const maxKm = nearest.rangeKm;

    if (nearest.distanceKm > maxKm) {
      return res.json({
        success: true,
        withinRange: false,
        nearestDistanceKm: nearest.distanceKm,
        maxDeliveryDistanceKm: maxKm,
        message: `You're ${nearest.distanceKm} km from our nearest Express store, which is beyond our ${maxKm} km delivery range.`,
        redirectTo: 'koyambedu',
      });
    }

    res.json({
      success: true,
      withinRange: true,
      store: { _id: nearest.store._id, name: nearest.store.name, code: nearest.store.code, location: nearest.store.location, deliverySlots: nearest.store.deliverySlots },
      distanceKm: nearest.distanceKm,
      estimatedDeliveryMinutes: computeDeliveryEta(nearest.distanceKm, config, nearest.store),
    });
  } catch (err) {
    console.error('[express.findNearestStore]', err);
    fail(res, 500, 'Failed to find nearest store');
  }
};

// ── All active stores, for the customer to choose from directly ─────────
// Unlike findNearestStore (auto-picks the single closest one and redirects),
// this lists every active store so the customer can see and pick whichever
// one they want. Distance is included (sorted nearest-first) whenever lat/
// lng is provided, but every active store is returned regardless of
// distance — the max-delivery-range cutoff used by findNearestStore does
// not apply here, since the customer is choosing, not being auto-routed.
const listActiveStores = async (req, res) => {
  try {
    const { lat, lng } = req.query;
    const config = await getMarginConfig();
    if (!config.isEnabled) {
      return res.json({ success: true, expressDisabled: true, stores: [], message: 'Eptomart Express is currently unavailable.' });
    }

    const activeStores = await ExpressStore.find({ isActive: true, isArchived: false, onlineShopEnabled: true })
      .select('name code address city location isPaused pauseMessage deliverySlots deliveryFeeConfig')
      .lean();

    let stores = activeStores.map(s => {
      const dKm = (lat != null && lng != null) ? distanceKm({ lat: Number(lat), lng: Number(lng) }, s.location) : null;
      return {
        _id: s._id, name: s.name, code: s.code, address: s.address, city: s.city,
        isPaused: !!s.isPaused, pauseMessage: s.pauseMessage || null,
        distanceKm: dKm,
        estimatedDeliveryMinutes: dKm != null ? computeDeliveryEta(dKm, config, s) : null,
        maxDeliveryDistanceKm: s.deliveryFeeConfig?.maxDeliveryDistanceKm ?? config.maxDeliveryDistanceKm ?? 12,
        deliverySlots: s.deliverySlots,
      };
    });

    stores = stores.sort((a, b) => {
      if (a.distanceKm != null && b.distanceKm != null) return a.distanceKm - b.distanceKm;
      return a.name.localeCompare(b.name);
    });

    res.json({ success: true, stores });
  } catch (err) {
    console.error('[express.listActiveStores]', err);
    fail(res, 500, 'Failed to load stores');
  }
};

// ── Live delivery ETA for an already-selected store ──────────────────────
// The customer's chosen store (and the ETA computed for it) is cached in
// the frontend's localStorage so a returning visitor skips re-pinning
// their location — but that means the cached estimatedDeliveryMinutes can
// go stale (admin changes the delivery-time tiers) or be entirely missing
// (the customer picked a store from the list without sharing their
// location at all, so no distance was ever known). ExpressShop.jsx calls
// this once on load — silently, using the browser's last-known/granted
// geolocation — to refresh the "Delivery in ~X min" badge with a current
// number instead of showing a stale or missing one indefinitely.
const getStoreEta = async (req, res) => {
  try {
    const { storeId } = req.params;
    const { lat, lng } = req.query;
    if (lat == null || lng == null) return fail(res, 400, 'lat and lng are required');
    const store = await ExpressStore.findOne({ _id: storeId, isActive: true, isArchived: false }).select('location deliveryFeeConfig').lean();
    if (!store) return fail(res, 404, 'Store not found');
    const config = await getMarginConfig();
    const dKm = distanceKm({ lat: Number(lat), lng: Number(lng) }, store.location);
    res.json({ success: true, distanceKm: dKm, estimatedDeliveryMinutes: computeDeliveryEta(dKm, config, store) });
  } catch (err) {
    console.error('[express.getStoreEta]', err);
    fail(res, 500, 'Failed to compute delivery estimate');
  }
};

// ── Online catalogue (admin-curated subset of Koyambedu Daily's catalog,
// per store) — separate from getCatalogue below, which is driven by
// ExpressStoreProduct's physical stock/availability. This one is driven by
// ExpressOnlineListing: only products an admin has explicitly enabled
// online for this store show up, at the admin-set online price. Response
// shape intentionally matches getCatalogue's exactly, so the shop page
// needs no changes beyond which URL it calls.
const _getOnlineCatalogueUncached = async (req, res) => {
  try {
    const { storeId } = req.params;
    // isActive deliberately left OUT of this query (unlike isArchived,
    // which is a true soft-delete) — a store with the master on/off switch
    // flipped off should behave exactly like a paused one for a customer
    // who already has it selected: still browsable, with a "we'll be back
    // soon" banner, not a hard 404 that dumps them out with a generic
    // "failed to load products" error and no indication of why. Checkout
    // itself is still correctly blocked either way (see priceCart).
    const store = await ExpressStore.findOne({ _id: storeId, isArchived: false, onlineShopEnabled: true });
    if (!store) return fail(res, 404, 'Store not found or inactive');
    // Category photos set by the owner (name → image) for the shop's category tiles
    let categoryImages = {};
    try { if (require('mongoose').connection.readyState !== 1) throw new Error('db'); const cats = await require('../models/ExpressCategory').find({ store: storeId, isActive: true, image: { $nin: [null, ''] } }).select('name image').lean(); categoryImages = Object.fromEntries((cats || []).map(c => [c.name, c.image])); } catch { /* optional */ }

    let listings = await ExpressOnlineListing.find({ store: storeId, isEnabled: true, price: { $ne: null } })
      .populate({ path: 'koyambeduProduct', select: 'name nameTamil description images category', populate: { path: 'category', select: 'name' } })
      .populate({ path: 'product', select: 'unit name nameOverride nameTamil nameTanglish description image category isCombo isWeightBased minOrderQty maxOrderQty' })
      .lean();

    const productIds = listings.map(l => l.product?._id).filter(Boolean);
    const storeProducts = await ExpressStoreProduct.find({ store: storeId, product: { $in: productIds } })
      .select('product subStore stockQty manualOut approval minQtyOverride maxQtyOverride').lean();
    await require('../services/expressStoreMode').applyStock(storeId, storeProducts);
    const limitsByProduct = Object.fromEntries(storeProducts.map(sp => [String(sp.product), sp]));
    // Hide anything still awaiting (or denied) super-admin approval.
    const notLive = new Set(storeProducts.filter(sp => NOT_LIVE.includes(sp.approval?.status)).map(sp => String(sp.product)));
    if (notLive.size) listings = listings.filter(l => !notLive.has(String(l.product?._id)));
    const a88Boost = await require('../services/a88Service').stockBoost(storeId, productIds);
    const unlimitedMode = await require('../services/expressStoreMode').isAlwaysInStock(storeId);
    const stockByProduct = Object.fromEntries(storeProducts.map(sp => [String(sp.product), unlimitedMode ? sp.stockQty : sp.stockQty + (a88Boost.get(String(sp.product)) || 0)]));

    // Every listing needs a resolved ExpressProduct (`l.product`) to be
    // sellable — Koyambedu-linked listings additionally need the populated
    // `koyambeduProduct` for display fields; native listings (no
    // koyambeduProduct at all) get display fields from `l.product` itself,
    // never from Koyambedu Daily.
    const catalogue = listings
      .filter(l => l.product) // both native and Koyambedu-linked listings need a resolved ExpressProduct
      .map(l => {
        const isNative = !l.koyambeduProduct;
        const display = isNative ? l.product : l.koyambeduProduct;
        // Native products store category as a plain string (ExpressProduct.
        // category); Koyambedu-linked products store it as a populated
        // KoyambeduCategory ref — resolve both to the same plain string so
        // the shop's category chips never show a raw ObjectId.
        const categoryName = isNative ? (display?.category || null) : (display?.category?.name || null);
        return {
          storeProductId: l._id,
          subStore: limitsByProduct[String(l.product._id)]?.subStore ? String(limitsByProduct[String(l.product._id)].subStore) : null,
          product: {
            _id: l.product._id,
            name: (!isNative && l.product?.nameOverride) || display?.name,
            nameTamil: display?.nameTamil || undefined,
            nameTanglish: display?.nameTanglish || undefined,
            description: display?.description,
            category: categoryName,
            unit: l.product.unit,
            image: isNative
              ? (display?.image || null)
              : (display?.images?.find(i => i.isPrimary)?.url || display?.images?.[0]?.url || null),
            isCombo: !!l.product.isCombo,
            isWeightBased: l.product.isWeightBased !== false,
            minOrderQty: limitsByProduct[String(l.product._id)]?.minQtyOverride ?? (l.product.minOrderQty || 0.25),
            maxOrderQty: limitsByProduct[String(l.product._id)]?.maxQtyOverride ?? (l.product.maxOrderQty || null),
          },
          stockQty: stockByProduct[String(l.product._id)] || 0,
          pricePerUnit: l.price,
          // Display-only "strike-through" MRP + discount badge — only sent
          // when it's genuinely higher than the selling price, so the
          // frontend never has to re-check that itself.
          mrp: (l.mrp && l.mrp > l.price) ? l.mrp : null,
          discountPercent: (l.mrp && l.mrp > l.price) ? Math.round(((l.mrp - l.price) / l.mrp) * 100) : 0,
        };
      })
      .filter(it => it.product.name); // drop anything that somehow has no display name

    // Categories the Super Admin switched OFF for every store are held back here (a store's own hidden list is applied by the app)
    try {
      const off = await require('../services/expressAvailability').globallyOffCategories();
      if (off.size) for (let i = catalogue.length - 1; i >= 0; i--) if (off.has(String(catalogue[i].product.isCombo ? 'Combos' : (catalogue[i].product.category || '')).trim().toLowerCase())) catalogue.splice(i, 1);
    } catch (e) { console.error('[express.categoryOff]', e.message); }

    // Sub-stores (additive): only when the admin switched them on for this store. Products sitting in a hidden / inactive
    // sub-store are held back; everything else is delivered exactly as before. Disabled stores get no extra data at all.
    let subStores = { enabled: false, items: [] };
    try {
      if (store.subStores?.enabled) {
        const subSvc = require('./expressSubStoreController');
        subStores = await subSvc.publicShape(store, catalogue.map(it => it.subStore));
        const visible = new Set(subStores.items.map(i => i._id));
        for (let i = catalogue.length - 1; i >= 0; i--) if (catalogue[i].subStore && !visible.has(catalogue[i].subStore)) catalogue.splice(i, 1);
      } else { for (const it of catalogue) delete it.subStore; }
    } catch (e) { console.error('[express.subStores]', e.message); }

    const config = await getMarginConfig();
    const feeConfig = resolveDeliveryFeeConfig(store, config);
    res.json({
      success: true,
      store: {
        _id: store._id, name: store.name,
        // isPaused (temporary hold) and !isActive (master off) both render
        // the same "we'll be back soon" banner on the frontend — merged
        // into one flag here so ExpressShop doesn't need to know about two
        // separate switches.
        isPaused: !!store.isPaused || !store.isActive, pauseMessage: store.pauseMessage || null,
      },
      layout: {
        view: store.shopLayout?.view || 'grid', columns: store.shopLayout?.columns || 2, categoryStyle: store.shopLayout?.categoryStyle || 'chips',
        categoryOrder: store.shopLayout?.categoryOrder || [], hiddenCategories: store.shopLayout?.hiddenCategories || [],
        hideMax: true, categoryImages, homeStyle: store.shopLayout?.homeStyle || 'classic', animations: store.shopLayout?.animations !== false,
      },
      delivery: {
        minOrderForFreeDelivery: feeConfig.minOrderForFreeDelivery,
        deliveryFeeBelowMinimum: feeConfig.deliveryFeeBelowMinimum,
        maxDeliveryDistanceKm: feeConfig.maxDeliveryDistanceKm,
        freeDeliveryDistanceKm: feeConfig.freeDeliveryDistanceKm,
        distanceStepKm: feeConfig.distanceStepKm,
        distanceChargePerStep: feeConfig.distanceChargePerStep,
      },
      catalogue,
      subStores,
    });
  } catch (err) {
    console.error('[express.getOnlineCatalogue]', err);
    fail(res, 500, 'Failed to load catalogue');
  }
};

// Public catalogue is read on every shop open. Served stale-while-revalidate: customers get the last
// build instantly (fresh for 20s, usable up to 10 min) while a refresh runs behind the scenes, and a
// background warmer keeps recently-opened stores fresh. Sales / owner edits just mark it stale.
const { swr: ttlSwr, invalidate: ttlInvalidate } = require('../utils/ttlCache');
const clearCatalogueCache = (storeId) => ttlInvalidate(`express:cat:${storeId}`);
const _recentStores = new Map(); // storeId -> last requested ms
let _warmer = null;
function _buildCatalogue(req) {
  return new Promise((resolve, reject) => {
    const cap = { code: 200, status(c) { cap.code = c; return cap; },
      json(b) { if (cap.code === 200 && b?.success) resolve(b); else reject(Object.assign(new Error('not cacheable'), { cap: { code: cap.code, body: b } })); } };
    _getOnlineCatalogueUncached(req, cap).catch(reject);
  });
}
function _startCatalogueWarmer() {
  if (_warmer || process.env.NODE_ENV === 'test') return;
  _warmer = setInterval(() => {
    const cutoff = Date.now() - 30 * 60 * 1000;
    for (const [storeId, at] of _recentStores) {
      if (at < cutoff) { _recentStores.delete(storeId); continue; }
      ttlSwr(`express:cat:${storeId}`, 0, 10 * 60 * 1000, () => _buildCatalogue({ params: { storeId } })).catch(() => {});
    }
  }, 15000);
  _warmer.unref?.();
}
// Lightweight category list for the Categories tab — built from the (cached) catalogue, so it is instant and
// always matches what the shop shows (store-hidden and Super-Admin-off categories already excluded).
const getStoreCategories = async (req, res) => {
  try {
    const { storeId } = req.params;
    const body = await ttlSwr(`express:cat:${storeId}`, 20000, 10 * 60 * 1000, () => _buildCatalogue(req));
    const hidden = new Set((body.layout?.hiddenCategories || []).map(c => String(c).toLowerCase()));
    const map = new Map();
    for (const it of body.catalogue || []) {
      const name = it.product.isCombo ? 'Combos' : (it.product.category || '');
      if (!name || hidden.has(name.toLowerCase())) continue;
      const e = map.get(name) || { name, count: 0, image: (body.layout?.categoryImages || {})[name] || null };
      e.count += 1; if (!e.image && it.product.image) e.image = it.product.image; map.set(name, e);
    }
    const order = body.layout?.categoryOrder || [];
    const cats = [...map.values()].sort((a, b) => { const ia = order.indexOf(a.name), ib = order.indexOf(b.name); return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || a.name.localeCompare(b.name); });
    res.json({ success: true, store: body.store, categories: cats });
  } catch (e) {
    if (e.cap) return res.status(e.cap.code).json(e.cap.body);
    console.error('[express.getStoreCategories]', e); res.status(500).json({ success: false, message: 'Failed to load categories' });
  }
};
const getOnlineCatalogue = async (req, res) => {
  try {
    const { storeId } = req.params;
    _recentStores.set(String(storeId), Date.now()); _startCatalogueWarmer();
    const body = await ttlSwr(`express:cat:${storeId}`, 20000, 10 * 60 * 1000, () => _buildCatalogue(req));
    res.json(body);
  } catch (e) {
    if (e.cap) return res.status(e.cap.code).json(e.cap.body);
    console.error('[express.getOnlineCatalogue]', e);
    res.status(500).json({ success: false, message: 'Failed to load products' });
  }
};

// ── Single product detail (for the product detail page) ─────────────────
// GET /express/stores/:storeId/online-catalogue/:productId — productId is
// always the ExpressProduct id (same id used throughout the cart/catalogue
// response), so this works identically for native and Koyambedu-linked
// products. Returns everything getOnlineCatalogue returns for one item,
// plus comboContents when it's a combo (already a name/unit/qty snapshot
// on the ExpressProduct itself — no further lookups needed).
const getOnlineCatalogueItem = async (req, res) => {
  try {
    const { storeId, productId } = req.params;
    // See getOnlineCatalogue above — isActive is deliberately not part of
    // this filter, so a paused-via-master-switch store stays browsable.
    const store = await ExpressStore.findOne({ _id: storeId, isArchived: false, onlineShopEnabled: true });
    if (!store) return fail(res, 404, 'Store not found or inactive');

    const listing = await ExpressOnlineListing.findOne({ store: storeId, product: productId, isEnabled: true, price: { $ne: null } })
      .populate({ path: 'koyambeduProduct', select: 'name description images category', populate: { path: 'category', select: 'name' } })
      .populate({ path: 'product', select: 'unit name nameOverride description image category isCombo comboContents isWeightBased minOrderQty maxOrderQty' })
      .lean();
    if (!listing || !listing.product) return fail(res, 404, 'Product not available at this store');

    const stockDoc = await ExpressStoreProduct.findOne({ store: storeId, product: productId }).select('stockQty manualOut approval minQtyOverride maxQtyOverride').lean();
    const unlimitedDetail = await require('../services/expressStoreMode').applyStock(storeId, [stockDoc]);
    if (NOT_LIVE.includes(stockDoc?.approval?.status)) return fail(res, 404, 'Product not available at this store');

    const isNative = !listing.koyambeduProduct;
    const display = isNative ? listing.product : listing.koyambeduProduct;
    const categoryName = isNative ? (display?.category || null) : (display?.category?.name || null);

    res.json({
      success: true,
      store: { _id: store._id, name: store.name },
      product: {
        _id: listing.product._id,
        name: (!isNative && listing.product?.nameOverride) || display?.name,
        description: display?.description,
        category: categoryName,
        unit: listing.product.unit,
        image: isNative
          ? (display?.image || null)
          : (display?.images?.find(i => i.isPrimary)?.url || display?.images?.[0]?.url || null),
        isCombo: !!listing.product.isCombo,
        comboContents: listing.product.isCombo ? (listing.product.comboContents || []) : [],
        isWeightBased: listing.product.isWeightBased !== false,
        minOrderQty: stockDoc?.minQtyOverride ?? (listing.product.minOrderQty || 0.25),
        maxOrderQty: stockDoc?.maxQtyOverride ?? (listing.product.maxOrderQty || null),
      },
      stockQty: unlimitedDetail ? (stockDoc?.stockQty || 0) : (stockDoc?.stockQty || 0) + ((await require('../services/a88Service').stockBoost(storeId, [productId])).get(String(productId)) || 0),
      pricePerUnit: listing.price,
      mrp: (listing.mrp && listing.mrp > listing.price) ? listing.mrp : null,
      discountPercent: (listing.mrp && listing.mrp > listing.price) ? Math.round(((listing.mrp - listing.price) / listing.mrp) * 100) : 0,
    });
  } catch (err) {
    console.error('[express.getOnlineCatalogueItem]', err);
    fail(res, 500, 'Failed to load product');
  }
};

// ── Store catalogue (section 8 — customer shops without seeing which store) ─
const getCatalogue = async (req, res) => {
  try {
    const { storeId } = req.params;
    const store = await ExpressStore.findOne({ _id: storeId, isActive: true, isArchived: false, onlineShopEnabled: true });
    if (!store) return fail(res, 404, 'Store not found or inactive');

    const config = await getMarginConfig();
    const storeProductsAll = await ExpressStoreProduct.find({ store: storeId, isAvailable: true, ...LIVE_FILTER })
      .populate({
        path: 'product', match: { isActive: true },
        populate: {
          path: 'koyambeduProduct', select: 'name description images category',
          populate: { path: 'category', select: 'name' },
        },
      })
      .lean();
    await require('../services/expressStoreMode').applyStock(storeId, storeProductsAll);
    const a88Boost = await require('../services/a88Service').stockBoost(storeId, storeProductsAll.map(sp => sp.product?._id).filter(Boolean));
    const storeProducts = storeProductsAll.filter(sp => (sp.stockQty + (a88Boost.get(String(sp.product?._id)) || 0)) > 0).map(sp => ({ ...sp, stockQty: sp.stockQty + (a88Boost.get(String(sp.product?._id)) || 0) }));

    // Name/description/image always come live from the linked Koyambedu
    // Daily product — Express never stores its own copy of these (see
    // ExpressProduct.js). Drop any store-product whose link is broken
    // (product deactivated/deleted, or the underlying Koyambedu product
    // itself was removed) rather than showing a blank/broken card.
    const catalogue = storeProducts
      .filter(sp => sp.product?.koyambeduProduct)
      .map(sp => {
        const pricing = computeSellingPrice(sp.product, config, 1);
        const kb = sp.product.koyambeduProduct;
        return {
          storeProductId: sp._id,
          product: {
            _id: sp.product._id,
            name: sp.product.nameOverride || kb.name,
            description: kb.description,
            category: kb.category?.name || null,
            unit: sp.product.unit,
            image: kb.images?.find(i => i.isPrimary)?.url || kb.images?.[0]?.url || null,
            isWeightBased: sp.product.isWeightBased !== false,
            minOrderQty: sp.minQtyOverride ?? (sp.product.minOrderQty || 0.25),
            maxOrderQty: sp.maxQtyOverride ?? (sp.product.maxOrderQty || null),
          },
          stockQty: sp.stockQty,
          // A per-store price override (admin-set when assigning this
          // product to this store) wins over the globally-computed margin
          // price — see ExpressStoreProduct.priceOverride.
          pricePerUnit: sp.priceOverride ?? pricing.sellingPricePerUnit,
        };
      });

    res.json({ success: true, store: { _id: store._id, name: store.name }, catalogue });
  } catch (err) {
    console.error('[express.getCatalogue]', err);
    fail(res, 500, 'Failed to load store catalogue');
  }
};

// ── Cart ─────────────────────────────────────────────────────────────────

async function computeCartWeightKg(cart) {
  if (!cart?.items?.length) return 0;
  const productIds = cart.items.map(i => i.product);
  let q = ExpressProduct.find({ _id: { $in: productIds } });
  if (q && typeof q.populate === 'function') q = q.populate({ path: 'koyambeduProduct', select: 'images' });
  const products = await q.lean();
  const byId = new Map(products.map(p => [String(p._id), p]));
  // attach a display photo to each line (cart rows only store name/price/qty)
  for (const item of cart.items) {
    const p = byId.get(String(item.product));
    if (!p) continue;
    const kb = p.koyambeduProduct;
    item.image = p.image || kb?.images?.find?.(i => i.isPrimary)?.url || kb?.images?.[0]?.url || null;
  }
  return cart.items.reduce((sum, item) => {
    const product = byId.get(String(item.product));
    if (!product) return sum;
    return sum + toKgEquivalent(product, item.quantity);
  }, 0);
}

async function buildCartResponse(cart, config) {
  if (!cart) return { items: [], itemCount: 0, subtotal: 0, totalWeightKg: 0, largeOrderWarning: false };
  // weight, store info and checkout groups are independent → fetched together
  const storeP = ExpressStore.findById(cart.store).select('name isPaused isActive pauseMessage subStores mainDelivery closures shopLayout.hiddenCategories').lean().catch(() => null);
  const [weightRaw, storeDoc] = await Promise.all([computeCartWeightKg(cart), storeP]);
  const totalWeightKg = Math.round(weightRaw * 100) / 100;
  const subtotal = roundRupee(cart.items.reduce((sum, i) => sum + i.price * i.quantity, 0));
  const threshold = config.largeOrderThresholdKg || 12;
  // The cart belongs to ONE store (the one its items were added from). Send the
  // name/hold state so the app can tell the customer when they are browsing a
  // different store than the one their cart (and checkout) is actually tied to.
  let storeName = null, storeIsPaused = false, storeClosedMessage = null;
  if (storeDoc) { storeName = storeDoc.name; storeIsPaused = !!storeDoc.isPaused || !storeDoc.isActive; if (storeIsPaused) storeClosedMessage = storeDoc.pauseMessage || 'This store is closed right now. Your cart is saved — you can check out once it reopens.'; }
  // Lines that can't be bought now (category / sub-store switched off, item unavailable) — with the owner's reason
  let issues = new Map();
  try { if (require('mongoose').connection.readyState === 1) issues = await require('../services/expressAvailability').cartIssues(cart.store, cart.items.map(i => i.product), storeDoc); } catch { /* optional */ }
  for (const it of cart.items) { const m = issues.get(String(it.product)); if (m) it.issue = m; else delete it.issue; }
  // Checkout groups: items from a sub-store set to "separate checkout" are paid/delivered as their own order
  let groups = [{ key: 'main', name: 'Main shop', itemCount: cart.items.length, subtotal }];
  try {
    const gm = await require('../services/expressAvailability').lineGroups(cart.store, cart.items.map(i => i.product), storeDoc);
    const g = new Map();
    for (const it of cart.items) {
      const k = gm.get(String(it.product)) || { key: 'main', name: 'Main shop' };
      const e = g.get(k.key) || { key: k.key, name: k.name, gift: false, metas: [], itemCount: 0, subtotal: 0 };
      e.metas.push(k); if (k.gift) e.gift = true;
      e.itemCount += 1; e.subtotal = roundRupee(e.subtotal + it.price * it.quantity); g.set(k.key, e);
      it.group = k.key;
    }
    for (const e of g.values()) { Object.assign(e, require('../services/expressAvailability').groupMode(e.metas)); delete e.metas; }
    groups = [...g.values()].sort((a, b) => (a.key === 'main' ? -1 : b.key === 'main' ? 1 : a.name.localeCompare(b.name)));
  } catch (e) { console.error('[express.cart.groups] grouping failed, showing one group:', e.message); /* grouping is optional — the cart still works as one */ }
  return {
    _id: cart._id,
    store: cart.store,
    groups, splitCheckout: groups.length > 1,
    storeName,
    storeIsPaused, storeClosedMessage,
    unavailableCount: issues.size,
    items: cart.items,
    // Number of DIFFERENT items in the cart (not the sum of quantities —
    // 2.5 kg of tomato is one item, not 2.5).
    itemCount: cart.items.length,
    subtotal,
    totalWeightKg,
    largeOrderWarning: totalWeightKg > threshold,
    largeOrderAction: config.largeOrderAction,
    largeOrderThresholdKg: threshold,
  };
}

const getCart = async (req, res) => {
  try {
    const cart = await ExpressCart.findOne({ user: req.user._id }).lean();
    const config = await getMarginConfig();
    res.json({ success: true, cart: await buildCartResponse(cart, config) });
  } catch (err) {
    console.error('[express.getCart]', err);
    fail(res, 500, 'Failed to load cart');
  }
};

const addToCart = async (req, res) => {
  try {
    const { storeId, productId, quantity = 1 } = req.body;
    if (!storeId || !productId) return fail(res, 400, 'storeId and productId are required');
    if (!Number.isFinite(Number(quantity)) || Number(quantity) <= 0) return fail(res, 400, 'quantity must be a positive number');

    // Independent lookups run together (was one-after-another)
    const [store, storeProduct, config, cartDoc] = await Promise.all([
      ExpressStore.findById(storeId).select('isActive isArchived').lean(),
      ExpressStoreProduct.findOne({ store: storeId, product: productId, isAvailable: true, ...LIVE_FILTER })
        .populate({ path: 'product', populate: { path: 'koyambeduProduct', select: 'name' } }),
      getMarginConfig(),
      ExpressCart.findOne({ user: req.user._id }),
    ]);
    if (!store || !store.isActive || store.isArchived) return fail(res, 400, 'This store is no longer available.');
    // Deliberately NOT blocked by store.isPaused — customers can keep
    // browsing and building their cart while a store is on hold for high
    // demand; only checkout (priceCart below) is gated until the store
    // reopens, so nobody loses the items they picked out while waiting.

    // Product is sellable whether it's Koyambedu-linked (name comes from
    // the populated koyambeduProduct) or a native Express product/combo
    // (name lives directly on the ExpressProduct document) — either way we
    // just need the ExpressProduct itself to exist.
    if (!storeProduct || !storeProduct.product) return fail(res, 404, 'Product not available at this store');

    const pricing = computeSellingPrice(storeProduct.product, config, 1);
    const productName = storeProduct.product.nameOverride || storeProduct.product.koyambeduProduct?.name || storeProduct.product.name;

    let cart = cartDoc;

    // A cart is tied to exactly one store — if the customer already has
    // items from a different store, starting fresh here is the correct
    // behaviour (spec section 8: customer only ever sees one store's
    // catalogue at a time).
    if (cart && String(cart.store) !== String(storeId)) {
      cart.items = [];
      cart.store = storeId;
    }
    if (!cart) {
      cart = new ExpressCart({ user: req.user._id, store: storeId, items: [] });
    }

    const existing = cart.items.find(i => String(i.product) === String(productId));
    // Checked against the TOTAL the cart would hold after this add
    // (existing quantity + what's being added now), not just the quantity
    // in this one request — otherwise three separate adds of, say, 5 units
    // each would each individually pass a 10-in-stock check while the cart
    // silently accumulates to 15, only surfacing as a confusing "only 10
    // left" error much later at checkout instead of being stopped here.
    const requestedTotal = (existing?.quantity || 0) + Number(quantity);
    // A88 top-up is only looked up when the shelf alone can't cover the request (the common case needs no extra queries)
    if (!(await require('../services/expressStoreMode').applyStock(storeId, [storeProduct])) && storeProduct.stockQty < requestedTotal) storeProduct.stockQty += (await require('../services/a88Service').stockBoost(storeId, [productId])).get(String(productId)) || 0;
    if (storeProduct.stockQty < requestedTotal) {
      return fail(res, 400, existing
        ? `Only ${storeProduct.stockQty} of "${productName}" available — you already have ${existing.quantity} in your cart.`
        : `Only ${storeProduct.stockQty} of "${productName}" left in stock.`);
    }
    // Merchant-set per-order cap (maxOrderQty) — a business rule distinct
    // from stock availability, checked in addition to it, not instead of it.
    const minOrderQty = storeProduct.minQtyOverride ?? storeProduct.product.minOrderQty;
    if (minOrderQty != null && requestedTotal < minOrderQty) {
      return fail(res, 400, `Minimum order for "${productName}" is ${minOrderQty}${storeProduct.product.unit === 'kg' ? ' kg' : ''}.`);
    }
    const maxOrderQty = storeProduct.maxQtyOverride ?? storeProduct.product.maxOrderQty;
    if (maxOrderQty != null && requestedTotal > maxOrderQty) {
      return fail(res, 400, `You can order at most ${maxOrderQty}${storeProduct.product.unit === 'kg' ? ' kg' : ''} of "${productName}" per order.`);
    }
    if (existing) {
      existing.quantity += Number(quantity);
    } else {
      cart.items.push({
        product: productId,
        name: productName,
        unit: storeProduct.product.unit,
        price: roundRupee(storeProduct.priceOverride ?? pricing.sellingPricePerUnit),
        quantity: Number(quantity),
      });
    }
    await cart.save();
    require('../services/expressActivityService').log(req.user._id, { store: storeId, type: 'cart_set', product: productId, name: productName, quantity: (existing ? existing.quantity : Number(quantity)) });

    res.json({ success: true, cart: await buildCartResponse(cart.toObject(), config) });
  } catch (err) {
    console.error('[express.addToCart]', err);
    fail(res, 500, 'Failed to add item to cart');
  }
};

const updateCartItem = async (req, res) => {
  try {
    const { productId, quantity } = req.body;
    if (!productId || quantity == null) return fail(res, 400, 'productId and quantity are required');
    if (!Number.isFinite(Number(quantity))) return fail(res, 400, 'quantity must be a number');

    const cart = await ExpressCart.findOne({ user: req.user._id });
    if (!cart) return fail(res, 404, 'Cart not found');

    if (Number(quantity) <= 0) {
      cart.items = cart.items.filter(i => String(i.product) !== String(productId));
    } else {
      const item = cart.items.find(i => String(i.product) === String(productId));
      if (!item) return fail(res, 404, 'Item not in cart');
      // This endpoint previously had NO stock check at all — the quantity
      // stepper on the shop page (+/-) calls this directly, so a customer
      // could step an item's quantity past what's actually in stock with
      // nothing stopping them, only discovering the mismatch much later as
      // a confusing "only N left" error at checkout. Validate here instead,
      // at the moment the quantity actually changes.
      const storeProduct = await ExpressStoreProduct.findOne({ store: cart.store, product: productId })
        .select('stockQty manualOut product minQtyOverride maxQtyOverride').populate({ path: 'product', select: 'minOrderQty maxOrderQty unit' }).lean();
      const minQ = storeProduct?.minQtyOverride ?? storeProduct?.product?.minOrderQty;
      if (minQ != null && Number(quantity) < minQ) {
        return fail(res, 400, `Minimum order for "${item.name}" is ${minQ}${storeProduct.product.unit === 'kg' ? ' kg' : ''}.`);
      }
      if (storeProduct && !(await require('../services/expressStoreMode').applyStock(cart.store, [storeProduct]))) storeProduct.stockQty += (await require('../services/a88Service').stockBoost(cart.store, [productId])).get(String(productId)) || 0;
      if (storeProduct && Number(quantity) > storeProduct.stockQty) {
        return fail(res, 400, `Only ${storeProduct.stockQty} of "${item.name}" left in stock.`);
      }
      const maxOrderQty = storeProduct?.maxQtyOverride ?? storeProduct?.product?.maxOrderQty;
      if (maxOrderQty != null && Number(quantity) > maxOrderQty) {
        return fail(res, 400, `You can order at most ${maxOrderQty}${storeProduct.product.unit === 'kg' ? ' kg' : ''} of "${item.name}" per order.`);
      }
      item.quantity = Number(quantity);
    }
    await cart.save();
    require('../services/expressActivityService').log(req.user._id, { store: cart.store, type: Number(quantity) <= 0 ? 'cart_remove' : 'cart_set', product: productId, name: cart.items.find(i => String(i.product) === String(productId))?.name, quantity: Number(quantity) });

    const config = await getMarginConfig();
    res.json({ success: true, cart: await buildCartResponse(cart.toObject(), config) });
  } catch (err) {
    console.error('[express.updateCartItem]', err);
    fail(res, 500, 'Failed to update cart item');
  }
};

const clearCart = async (req, res) => {
  try {
    const prev = await ExpressCart.findOneAndUpdate({ user: req.user._id }, { items: [] }).select('store').lean();
    if (prev) require('../services/expressActivityService').log(req.user._id, { store: prev.store, type: 'cart_clear' });
    res.json({ success: true, message: 'Cart cleared' });
  } catch (err) {
    console.error('[express.clearCart]', err);
    fail(res, 500, 'Failed to clear cart');
  }
};

// ── Checkout (Phase 3) ───────────────────────────────────────────────────

/**
 * Shared pricing/validation helper — the cart is always re-priced and
 * re-validated server-side against the live catalogue + current stock, so
 * what the customer confirms at checkout is always accurate (same pattern
 * as fruitBasketController.priceOrderRequest).
 */
async function priceCart(userId, deliveryAddress, couponCode, group) {
  const cart = await ExpressCart.findOne({ user: userId });
  if (!cart || cart.items.length === 0) {
    const err = new Error('Your cart is empty.'); err.statusCode = 400; throw err;
  }
  if (!deliveryAddress || !deliveryAddress.addressLine || !deliveryAddress.phone) {
    const err = new Error('Delivery address, name and phone are required.'); err.statusCode = 400; throw err;
  }

  const [config, store] = await Promise.all([getMarginConfig(), ExpressStore.findById(cart.store).lean()]);
  if (!config.isEnabled) {
    const err = new Error('Eptomart Express is currently unavailable.'); err.statusCode = 503; throw err;
  }

  // Archived (soft-deleted) is the only truly terminal state — the store is
  // gone, not coming back. Everything else (the master isActive switch
  // flipped off, or a temporary isPaused hold) looks identical to a
  // customer who already has items in their cart: "we're not taking orders
  // right now." Previously isActive=false fell through to this same cold
  // "no longer available" message with no waitlist capture, which read as
  // the hold feature being broken whenever a manager used the master
  // on/off switch instead of the dedicated pause toggle.
  if (!store || store.isArchived) {
    const err = new Error('This store is no longer available.'); err.statusCode = 400; throw err;
  }
  if (store.isPaused || !store.isActive) {
    // Log this as demand waiting to be served (before throwing) so Admin
    // sees exactly who wants to order and can call them back once the
    // store reopens, rather than this interest just disappearing.
    await recordHoldInterest(store._id, userId, cart, deliveryAddress);
    const err = new Error(store.pauseMessage || "We're experiencing high demand right now — we'll open orders again shortly! Your cart is saved, so you can check out the moment we're back.");
    err.statusCode = 409; err.storePaused = true; throw err;
  }

  // Distance-based delivery fee + hard out-of-range cutoff. Beyond
  // maxDeliveryDistanceKm we don't silently fail — we flag it specially so
  // the frontend can offer a "call us for a custom order" option instead.
  // feeConfig is resolved here (not further down, where it used to be) so
  // the hard cutoff itself can use a per-store override, not just the
  // global default.
  const feeConfig = resolveDeliveryFeeConfig(store, config);
  const distKm = distanceKm(
    { lat: Number(deliveryAddress.lat), lng: Number(deliveryAddress.lng) },
    store.location
  );
  const maxKm = feeConfig.maxDeliveryDistanceKm;
  // No usable coordinates = we can't prove the address is inside the delivery range → never let it through unchecked
  if (!Number.isFinite(distKm)) {
    const err = new Error('We could not find your delivery location. Please pick your address on the map (or use your current location) so we can confirm we deliver there.');
    err.statusCode = 400; err.needsPin = true; throw err;
  }
  if (distKm > maxKm) {
    const err = new Error(`You're ${distKm} km from this store, beyond our ${maxKm} km delivery range.`);
    err.statusCode = 400; err.outOfRange = true; err.distanceKm = distKm; err.maxDeliveryDistanceKm = maxKm;
    err.customOrderPhone = config.customOrderPhone || null;
    throw err;
  }

  // Only the products actually in the cart — loading the whole store catalogue here made every quote slow
  const cartPids = cart.items.map(l => l.product);
  const gmP = require('../services/expressAvailability').lineGroups(cart.store, cartPids);
  try {
    if (require('mongoose').connection.readyState === 1) {
      const bad = await require('../services/expressAvailability').cartIssues(cart.store, cartPids, store);
      const lines = cart.items.filter(l => bad.has(String(l.product)));
      if (lines.length) { const err = new Error(lines.map(l => `${l.name} — ${bad.get(String(l.product))}`).join('. ') + '. Please remove these items to continue.'); err.statusCode = 409; err.unavailable = lines.map(l => String(l.product)); throw err; }
    }
  } catch (e) { if (e.unavailable) throw e; }
  const storeProducts = await ExpressStoreProduct.find({ store: cart.store, product: { $in: cartPids }, isAvailable: true, ...LIVE_FILTER })
    .populate('product')
    .lean();
  const a88CoBoost = await require('../services/a88Service').stockBoost(cart.store, storeProducts.map(sp => sp.product?._id).filter(Boolean));
  if (!(await require('../services/expressStoreMode').applyStock(cart.store, storeProducts))) for (const sp of storeProducts) sp.stockQty += a88CoBoost.get(String(sp.product?._id)) || 0;
  const byProductId = new Map(storeProducts.map(sp => [String(sp.product?._id), sp]));

  const subNames = new Map();
  { const sids = [...new Set(storeProducts.map(sp => sp.subStore).filter(Boolean).map(String))];
    if (sids.length) (await require('../models/ExpressSubStore').find({ _id: { $in: sids } }).select('name').lean()).forEach(d => subNames.set(String(d._id), d.name)); }
  const items = [];
  let subtotal = 0;
  let totalWeightKg = 0;
  let itemsProcurementCost = 0;
  // Separate-checkout sub-stores: price only the chosen group's lines (other lines stay in the cart for their own checkout)
  const gm = await gmP;
  const keys = [...new Set(cart.items.map(l => (gm.get(String(l.product)) || { key: 'main' }).key))];
  const chosen = group || (keys.length === 1 ? keys[0] : null);
  if (!chosen) { const err = new Error('Your cart has items that are checked out separately. Please choose which to check out first.'); err.statusCode = 409; err.needsGroup = true; throw err; }
  const lines = cart.items.filter(l => (gm.get(String(l.product)) || { key: 'main' }).key === chosen);
  const groupMeta = { key: chosen, ...require('../services/expressAvailability').groupMode(lines.map(l => gm.get(String(l.product)))) };
  if (!lines.length) { const err = new Error('Nothing in your cart for that checkout.'); err.statusCode = 400; throw err; }
  for (const line of lines) {
    const sp = byProductId.get(String(line.product));
    if (!sp || !sp.product) { const err = new Error(`"${line.name}" is no longer available.`); err.statusCode = 400; throw err; }
    if (sp.stockQty < line.quantity) { const err = new Error(`Only ${sp.stockQty} of "${line.name}" left in stock.`); err.statusCode = 400; throw err; }
    const maxQ = sp.maxQtyOverride ?? sp.product.maxOrderQty;
    if (maxQ != null && line.quantity > maxQ) {
      const err = new Error(`You can order at most ${maxQ} of "${line.name}" per order.`); err.statusCode = 400; throw err;
    }

    const pricing = computeSellingPrice(sp.product, config, 1);
    const unitPrice = roundRupee(sp.priceOverride ?? pricing.sellingPricePerUnit);
    const lineTotal = roundRupee(unitPrice * line.quantity);
    subtotal += lineTotal;
    totalWeightKg += toKgEquivalent(sp.product, line.quantity);
    // Snapshot of what this line actually cost Express to procure+ship, for
    // bill-wise/overall profit reporting — see pricing.itemsProcurementCost.
    itemsProcurementCost += Math.round(pricing.baseCostPerUnit * line.quantity * 100) / 100;

    items.push({
      // Name comes from the cart line's own snapshot (captured from the
      // linked Koyambedu product at add-to-cart time) — sp.product itself
      // no longer carries a name field, see ExpressProduct.js.
      product: sp.product._id, name: line.name, unit: sp.product.unit,
      ...(sp.subStore && subNames.has(String(sp.subStore)) ? { subStore: sp.subStore, subStoreName: subNames.get(String(sp.subStore)) } : {}),
      unitPrice, quantity: line.quantity, lineTotal,
    });
  }
  totalWeightKg = Math.round(totalWeightKg * 100) / 100;

  const threshold = config.largeOrderThresholdKg || 12;
  if (totalWeightKg > threshold && config.largeOrderAction === 'block') {
    const err = new Error(`Orders above ${threshold} kg aren't supported on Eptomart Express — please use Koyambedu Daily instead.`);
    err.statusCode = 400; throw err;
  }

  const roundedSubtotal = roundRupee(subtotal);
  // Delivery fee = value-based fee (free above minOrderForFreeDelivery,
  // else a flat fee) PLUS the distance surcharge beyond the store's free
  // radius — the two stack, they don't replace each other. A store with no
  // distance surcharge configured (the default) gets distanceSurcharge = 0,
  // so its delivery fee is unchanged from before this feature existed.
  const valueFee = computeDeliveryFee(roundedSubtotal, feeConfig);
  const distanceSurcharge = computeDistanceSurcharge(distKm, feeConfig);
  const deliveryFee = roundRupee(valueFee + distanceSurcharge);
  const { couponDiscount, appliedCode } = await applyCoupon(couponCode, roundedSubtotal, cart.user);
  // Flat platform fee — global, admin-set (0 disables it), charged to the
  // customer alongside the delivery fee rather than quietly folded into it,
  // so it's always shown as its own line item.
  const platformFee = roundRupee(config.platformFeeAmount ?? 75);
  const total = Math.max(0, roundRupee(roundedSubtotal + deliveryFee + platformFee - couponDiscount));
  // This store's minimum order for the customer's distance, compared with the item total (before coupons and fees).
  // The quote only reports it; createRazorpayOrder refuses the order.
  const minOrderValue = minOrderForDistance(distKm, store);
  return {
    minOrderValue, minOrderShortBy: Math.max(0, minOrderValue - roundedSubtotal),
    cart, group: chosen, groupMeta, items, subtotal: roundedSubtotal, deliveryFee, platformFee, total, totalWeightKg,
    itemsProcurementCost: Math.round(itemsProcurementCost * 100) / 100,
    largeOrderWarning: totalWeightKg > threshold, distanceKm: distKm,
    estimatedDeliveryMinutes: computeDeliveryEta(distKm, config, store),
    minOrderForFreeDelivery: feeConfig.minOrderForFreeDelivery, deliveryFeeBelowMinimum: feeConfig.deliveryFeeBelowMinimum,
    // Breakdown so the frontend can show the customer exactly why the fee
    // is what it is (e.g. "₹18 delivery fee: 1 km beyond your free 5 km
    // radius, charged per 2 km"), instead of just a single opaque number.
    valueFee, distanceSurcharge,
    freeDeliveryDistanceKm: feeConfig.freeDeliveryDistanceKm, distanceStepKm: feeConfig.distanceStepKm,
    distanceChargePerStep: feeConfig.distanceChargePerStep, maxDeliveryDistanceKm: maxKm,
    couponCode: appliedCode, couponDiscount,
  };
}

/** POST /express/quote */
const getQuote = async (req, res) => {
  try {
    const { deliveryAddress, couponCode } = req.body;
    const priced = await priceCart(req.user._id, deliveryAddress, couponCode, req.body.group);
    // Wallet: shown always (so the customer sees the balance), applied only when asked.
    const walletBalance = req.user.isDemoAccount ? 0 : await walletSvc.getBalance(req.user._id, priced.cart?.store);
    const walletApplied = req.body.useWallet ? Math.min(walletBalance, priced.total) : 0;
    res.json({
      walletBalance, walletApplied, payable: Math.max(0, priced.total - walletApplied),
      success: true, items: priced.items, subtotal: priced.subtotal, deliveryFee: priced.deliveryFee,
      total: priced.total, totalWeightKg: priced.totalWeightKg, largeOrderWarning: priced.largeOrderWarning,
      distanceKm: priced.distanceKm, estimatedDeliveryMinutes: priced.estimatedDeliveryMinutes,
      minOrderForFreeDelivery: priced.minOrderForFreeDelivery, deliveryFeeBelowMinimum: priced.deliveryFeeBelowMinimum,
      platformFee: priced.platformFee,
      minOrderValue: priced.minOrderValue, minOrderShortBy: priced.minOrderShortBy,
      valueFee: priced.valueFee, distanceSurcharge: priced.distanceSurcharge,
      freeDeliveryDistanceKm: priced.freeDeliveryDistanceKm, distanceStepKm: priced.distanceStepKm,
      distanceChargePerStep: priced.distanceChargePerStep, maxDeliveryDistanceKm: priced.maxDeliveryDistanceKm,
      couponCode: priced.couponCode, couponDiscount: priced.couponDiscount, deliveryMode: priced.groupMeta?.mode || 'same_day',
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false, message: err.message, unavailable: err.unavailable || undefined,
        outOfRange: !!err.outOfRange, storePaused: !!err.storePaused, needsGroup: !!err.needsGroup,
        distanceKm: err.distanceKm, maxDeliveryDistanceKm: err.maxDeliveryDistanceKm, customOrderPhone: err.customOrderPhone,
      });
    }
    console.error('[express.getQuote]', err);
    fail(res, 500, 'Failed to price your order');
  }
};

/** POST /express/visit — records an Express page view (optionally authed) */
const trackVisit = async (req, res) => {
  try {
    const Analytics = require('../models/Analytics');
    const { parseUserAgent, getClientIp } = require('../utils/generateOtp');
    const raw = String(req.body?.page || '').slice(0, 120);
    const page = '/express' + (raw && raw !== '/' ? (raw.startsWith('/') ? raw : '/' + raw) : '/shop').replace(/^\/express/, '');
    const ua = req.headers['user-agent'] || '';
    const { browser, os, device } = parseUserAgent(ua);
    await Analytics.create({
      sessionId: req.headers['x-session-id'] || `express-${Date.now()}`,
      ip: getClientIp(req), page, referrer: req.headers.referer || '',
      userAgent: ua.substring(0, 200), browser, os, device,
      isBot: /bot|crawler|spider/i.test(ua),
      userId: req.user?._id || null, timestamp: new Date(),
    });
    res.json({ success: true });
  } catch (err) {
    res.json({ success: false }); // never surface analytics failures
  }
};

/** POST /express/orders/create-razorpay */
// IST date string N days from now
const istDatePlus = (n, now = new Date()) => new Date(now.getTime() + 5.5 * 3600 * 1000 + n * 86400000).toISOString().slice(0, 10);
function validPrebookSlot(slot, meta, now = new Date()) {
  if (!slot || !slot.date || !slot.label || slot.isQuick || /^quick/i.test(slot.label)) return false;
  return slot.date >= istDatePlus(meta.minDays || 1, now) && slot.date <= istDatePlus(meta.maxDays || 3, now);
}
const createRazorpayOrder = async (req, res) => {
  try {
    const { deliveryAddress, notes, deliverySlot, couponCode } = req.body;
    const SUBS = ['similar', 'call', 'remove'];
    const substitutionPref = SUBS.includes(req.body.substitutionPref) ? req.body.substitutionPref : 'call';
    const subMap = (req.body.substitutions && typeof req.body.substitutions === 'object') ? req.body.substitutions : {};
    const INSTR = ['leave_at_door', 'call_before', 'no_bell', 'hand_to_me', 'security'];
    const deliveryInstructions = (Array.isArray(req.body.deliveryInstructions) ? req.body.deliveryInstructions : []).filter(x => INSTR.includes(x));
    const priced = await priceCart(req.user._id, deliveryAddress, couponCode, req.body.group);
    if (priced.minOrderShortBy > 0) {
      return res.status(400).json({
        success: false, belowMinOrder: true, minOrderValue: priced.minOrderValue, minOrderShortBy: priced.minOrderShortBy,
        message: `Minimum order for your distance (${priced.distanceKm} km) is ₹${priced.minOrderValue}. Please add items worth ₹${priced.minOrderShortBy} more.`,
      });
    }
    // Pre-book sub-store: only a future date inside the owner's window — never Quick Delivery or today
    if (priced.groupMeta?.mode === 'prebook' || (priced.groupMeta?.mode === 'both' && deliverySlot && deliverySlot.date && deliverySlot.date > istDatePlus(0))) {
      const ok = validPrebookSlot(deliverySlot, priced.groupMeta);
      if (!ok) return fail(res, 409, `This section is delivered by pre-booking. Please choose a delivery date ${priced.groupMeta.minDays === priced.groupMeta.maxDays ? `${priced.groupMeta.minDays} day(s) from today` : `between ${priced.groupMeta.minDays} and ${priced.groupMeta.maxDays} days from today`}.`);
    }
    // A same-day window that has already started can't be promised — the customer must pick another slot / Quick Delivery
    if (deliverySlot) {
      const st = await ExpressStore.findById(priced.cart.store).select('deliverySlots').lean();
      if (slotAlreadyStarted(deliverySlot, st)) return fail(res, 409, 'That delivery slot has already started — please pick Quick Delivery or a later slot.');
    }

    const isDemo = !!req.user.isDemoAccount;
    // Wallet part (never for demo accounts). Remainder goes through Razorpay.
    const useWallet = !!req.body.useWallet && !isDemo;
    const walletApplied = useWallet ? Math.min(await walletSvc.getBalance(req.user._id, priced.cart.store), priced.total) : 0;
    const payable = Math.max(0, Math.round((priced.total - walletApplied) * 100) / 100);
    const walletOnly = !isDemo && useWallet && payable <= 0;
    const refundPreference = req.body.refundPreference === 'source' ? 'source' : 'wallet';

    const razorpay = (isDemo || walletOnly) ? null : getRazorpay();
    if (!isDemo && !walletOnly && !razorpay) return fail(res, 500, 'Payment gateway not configured');

    const orderId = genOrderId();
    const rzpOrder = (isDemo || walletOnly)
      ? { id: `${isDemo ? 'demo' : 'wallet'}_${orderId}` }
      : await razorpay.orders.create({
          amount: Math.round(payable * 100),
          currency: 'INR',
          receipt: orderId,
          payment_capture: 1,   // auto-capture so the webhook / sync see a captured payment, not just an authorised one
          notes: { expressOrderId: orderId, type: 'express_order' },
        });

    const order = await ExpressOrder.create({
      orderId,
      subStoreIds: [...new Set(priced.items.map(i => i.subStore && String(i.subStore)).filter(Boolean))],
      buyer: req.user._id,
      store: priced.cart.store,
      items: priced.items.map(i => ({ ...i, substitution: SUBS.includes(subMap[String(i.product)]) ? subMap[String(i.product)] : null })),
      checkoutGroup: priced.group && priced.group !== 'main' ? priced.group : null,
      substitutionPref, deliveryInstructions, deliveryNote: String(req.body.deliveryNote || '').slice(0, 200),
      deliveryAddress: {
        name: deliveryAddress.name, phone: deliveryAddress.phone,
        addressLine: deliveryAddress.addressLine, city: deliveryAddress.city || '',
        pincode: deliveryAddress.pincode || '',
        lat: deliveryAddress.lat, lng: deliveryAddress.lng, landmark: String(deliveryAddress.landmark || '').slice(0, 120),
      },
      refundPreference,
      paymentMethod: isDemo ? 'demo' : walletOnly ? 'wallet' : (walletApplied > 0 ? 'wallet+razorpay' : 'razorpay'),
      pricing: {
        walletApplied,
        subtotal: priced.subtotal, deliveryFee: priced.deliveryFee, platformFee: priced.platformFee, total: priced.total,
        couponCode: priced.couponCode || null, couponDiscount: priced.couponDiscount || 0,
        itemsProcurementCost: priced.itemsProcurementCost || 0,
      },
      totalWeightKg: priced.totalWeightKg,
      deliverySlot: deliverySlot ? {
        date: deliverySlot.date || null,
        label: deliverySlot.label || null,
        isNextDay: !!deliverySlot.isNextDay,
      } : undefined,
      razorpayOrderId: rzpOrder.id,
      isDemoOrder: isDemo,
      notes: notes || '',
      timeline: [{ status: 'placed', note: 'Order created, awaiting payment' }],
    });

    // Entire bill covered by the wallet → take the money now and confirm straight away.
    if (walletOnly) {
      const taken = await walletSvc.debitUpTo(req.user._id, priced.total, 'wallet_applied', { orderId, orderRef: order._id, note: 'Express order', storeId: priced.cart.store });
      if (taken < priced.total) {
        if (taken > 0) await walletSvc.reverseDebit(req.user._id, priced.cart.store, taken, { orderId, orderRef: order._id, note: 'Wallet changed during checkout — reversed' });
        await ExpressOrder.deleteOne({ _id: order._id });
        return fail(res, 409, 'Your wallet balance changed. Please review and try again.');
      }
      order.pricing.walletDebited = true;
      await confirmExpressPayment(order, { razorpayPaymentId: `wallet_${orderId}`, razorpaySignature: null });
      return res.json({ success: true, walletOnly: true, orderId: order._id, id: order._id, displayOrderId: order.orderId });
    }

    res.json({
      success: true, demoMode: isDemo, rzpOrderId: rzpOrder.id, amount: payable, walletApplied, currency: 'INR',
      orderId: order._id, keyId: isDemo ? null : process.env.RAZORPAY_KEY_ID,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false, message: err.message,
        outOfRange: !!err.outOfRange, storePaused: !!err.storePaused, needsGroup: !!err.needsGroup,
        distanceKm: err.distanceKm, maxDeliveryDistanceKm: err.maxDeliveryDistanceKm, customOrderPhone: err.customOrderPhone,
      });
    }
    console.error('[express.createRazorpayOrder]', err);
    fail(res, 500, 'Failed to start checkout');
  }
};

// ── Shared payment confirmation ─────────────────────────────────────────
// Used by verifyPayment (the normal client-callback path, below),
// expressRazorpayWebhook, and expressAdminController's manual-verify
// endpoint — all three "something told us this order is actually paid"
// entry points converge here so stock deduction, the razorpayFee snapshot,
// the buyer notification, and the cart clear only ever happen once, in one
// place, instead of three near-identical copies drifting apart over time.
// Mirrors Koyambedu Daily's confirmKoyambeduPayment for the same reason.
async function confirmExpressPayment(order, { razorpayPaymentId, razorpaySignature }) {
  order.paymentStatus = 'paid';
  order.razorpayPaymentId = razorpayPaymentId;
  order.razorpaySignature = razorpaySignature || null;
  // Payment received → order stays 'placed' until the store owner/admin confirms it by hand.
  order.orderStatus = 'placed';
  order.timeline.push({ status: 'placed', note: 'Payment received — awaiting store confirmation' });
  // Razorpay's own cut — flat 2% of what the customer actually paid,
  // online payments only (never for demo orders, which never really pay
  // Razorpay anything). Matches the same rate Koyambedu Daily's P&L uses
  // (RAZORPAY_FEE_PERCENT) for consistency across verticals.
  if (!order.isDemoOrder) {
    const cardPortion = Math.max(0, (order.pricing.total || 0) - (order.pricing.walletApplied || 0));
    order.pricing.razorpayFee = Math.round(cardPortion * 2) / 100;
  }
  // Wallet share of a part-wallet/part-card order is taken once, now that the
  // card part has actually been paid.
  if ((order.pricing.walletApplied || 0) > 0 && !order.pricing.walletDebited) {
    const got = await walletSvc.debitUpTo(order.buyer, order.pricing.walletApplied, 'wallet_applied', { orderId: order.orderId, orderRef: order._id, note: 'Express order', storeId: order.store });
    order.pricing.walletDebited = true;
    if (got < order.pricing.walletApplied) {
      order.notes = (order.notes ? order.notes + ' | ' : '') + `Wallet shortfall ₹${Math.round((order.pricing.walletApplied - got) * 100) / 100} at payment time — review.`;
    }
  }
  await order.save();
  notifyExpressBuyer(order, 'placed').catch(() => {});
  notifyExpressAdminNewOrder(order).catch(() => {});
  notifyExpressStoreTeam(order, 'new').catch(() => {});

  if (order.pricing?.couponCode) {
    EptoFreshCoupon.updateOne({ code: order.pricing.couponCode }, { $inc: { usedCount: 1 } }).catch(() => {});
  }

  // Deduct stock now that payment is confirmed. Money has already
  // changed hands at this point, so a stock shortfall (e.g. a POS sale at
  // the same store sold the last unit between checkout and payment
  // confirmation) must not block the order — clamp to zero and flag it
  // for the Store Manager to reconcile, rather than silently going
  // negative (which $inc alone would allow, bypassing the schema's
  // min: 0 validator).
  let stockShortfall = false;
  const alwaysInStock = await require('../services/expressStoreMode').isAlwaysInStock(order.store);   // online-only stores never deduct stock
  for (const item of (alwaysInStock ? [] : order.items)) {
    await require('../services/a88Service').pullForSale(order.store, item.product, item.quantity); // A88 covers a short shelf
    const updated = await ExpressStoreProduct.findOneAndUpdate(
      { store: order.store, product: item.product, stockQty: { $gte: item.quantity } },
      { $inc: { stockQty: -item.quantity } }
    );
    if (!updated) {
      await ExpressStoreProduct.findOneAndUpdate({ store: order.store, product: item.product }, { stockQty: 0 });
      stockShortfall = true;
    }
  }
  require('../services/a88Service').autoRefillStore(order.store, order.items.map(i => i.product)).catch(() => {});
  clearCatalogueCache(order.store);
  if (stockShortfall) {
    order.notes = (order.notes ? order.notes + ' | ' : '') + 'Stock shortfall at payment time — verify before fulfilling.';
    await order.save();
  }

  // Clear the cart that was just checked out — best-effort: whoever placed
  // this order (there's always a buyer on an ExpressOrder) gets their cart
  // cleared, same as the inline version this replaced.
  await ExpressCart.findOneAndUpdate({ user: order.buyer }, { $pull: { items: { product: { $in: order.items.map(i => i.product) } } } });   // only what was ordered — a separate-checkout group stays in the cart

  return order;
}

// Ask Razorpay directly what happened to this order's payment and confirm the order if it was paid. Safe to call any number
// of times (idempotent): a paid order is returned as-is. This is what rescues orders when the app never reached verify-payment
// (UPI app switch, lost network, app killed) and the webhook is late or not configured.
async function syncExpressPayment(order, razorpay = getRazorpay()) {
  if (order.paymentStatus === 'paid') return { status: 'paid', order };
  if (order.isDemoOrder || !order.razorpayOrderId || /^(demo|wallet)_/.test(order.razorpayOrderId) || !razorpay) return { status: order.paymentStatus, order };
  let list;
  try { list = await razorpay.orders.fetchPayments(order.razorpayOrderId); } catch (e) { return { status: order.paymentStatus, order, error: e.message }; }
  const items = list?.items || [];
  let pay = items.find(p => p.status === 'captured');
  if (!pay) {
    const auth = items.find(p => p.status === 'authorized');   // authorised but not captured (auto-capture off) — capture it now
    if (auth) { try { pay = await razorpay.payments.capture(auth.id, auth.amount, auth.currency || 'INR'); } catch (_) { pay = null; } }
  }
  if (!pay) return { status: items.some(p => p.status === 'failed') ? 'failed' : 'pending', order };
  // re-read so two concurrent syncs (poller + user) don't both confirm
  const fresh = await ExpressOrder.findById(order._id);
  if (!fresh || fresh.paymentStatus === 'paid') return { status: 'paid', order: fresh || order };
  await confirmExpressPayment(fresh, { razorpayPaymentId: pay.id, razorpaySignature: null });
  return { status: 'paid', order: fresh, reconciled: true };
}

/** POST /express/orders/:orderId/sync-payment — the customer's app asks us to re-check this order's payment with Razorpay */
const syncPayment = async (req, res) => {
  try {
    const order = await ExpressOrder.findOne({ _id: req.params.orderId, buyer: req.user._id });
    if (!order) return fail(res, 404, 'Order not found');
    const r = await syncExpressPayment(order);
    res.json({ success: true, paymentStatus: r.status, reconciled: !!r.reconciled });
  } catch (err) { console.error('[express.syncPayment]', err); fail(res, 500, 'Could not check the payment'); }
};

// Background safety net: every minute, re-check unpaid online orders from the last 24 h that are at least a minute old.
async function reconcilePendingPayments() {
  try {
    if (require('mongoose').connection.readyState !== 1 || !getRazorpay()) return { checked: 0, fixed: 0 };
    const now = Date.now();
    const orders = await ExpressOrder.find({ paymentStatus: { $in: ['pending', 'failed'] }, isDemoOrder: { $ne: true }, razorpayOrderId: { $exists: true, $ne: null },
      orderStatus: { $nin: ['cancelled'] }, createdAt: { $gte: new Date(now - 24 * 3600 * 1000), $lte: new Date(now - 60 * 1000) } }).sort({ createdAt: 1 }).limit(25);
    let fixed = 0;
    for (const o of orders) { const r = await syncExpressPayment(o); if (r.reconciled) { fixed++; console.log('[Express reconcile] confirmed', o.orderId); } }
    return { checked: orders.length, fixed };
  } catch (e) { console.error('[Express reconcile]', e.message); return { checked: 0, fixed: 0 }; }
}

/** POST /express/orders/verify-payment */
const verifyPayment = async (req, res) => {
  try {
    const { orderId, razorpayOrderId, razorpayPaymentId, razorpaySignature } = req.body;
    const order = await ExpressOrder.findOne({ _id: orderId, buyer: req.user._id });
    if (!order) return fail(res, 404, 'Order not found');

    if (order.paymentStatus === 'paid') {
      return res.json({ success: true, message: 'Payment already confirmed', orderId: order.orderId });
    }

    if (!order.isDemoOrder) {
      const secret = process.env.RAZORPAY_KEY_SECRET;
      const body = `${razorpayOrderId}|${razorpayPaymentId}`;
      const expectedSig = crypto.createHmac('sha256', secret).update(body).digest('hex');
      if (expectedSig !== razorpaySignature) {
        order.paymentStatus = 'failed';
        await order.save();
        return fail(res, 400, 'Payment verification failed');
      }
    }

    await confirmExpressPayment(order, { razorpayPaymentId, razorpaySignature });

    res.json({ success: true, message: 'Payment confirmed', orderId: order.orderId, id: order._id });
  } catch (err) {
    console.error('[express.verifyPayment]', err);
    fail(res, 500, 'Failed to verify payment');
  }
};

// ── POST /express/webhooks/razorpay ─────────────────────────────────────
// Server-to-server safety net, mirroring Koyambedu Daily's own webhook
// (koyambeduController.js): if the customer's browser/app never completes
// the verify-payment call above (closed the tab, lost network, app crashed
// right after Razorpay's checkout succeeded), the order would otherwise
// sit at paymentStatus="pending" forever even though Razorpay actually
// captured the money. Razorpay calls this URL directly from its own
// servers on payment.captured, independent of the customer's device.
//
// Unlike Koyambedu's version, this verifies the signature against the
// RAW request body (see the express.raw() middleware mounted for this
// exact path in server.js, ahead of the global express.json() parser) —
// re-stringifying an already-parsed JSON object is not guaranteed to
// byte-match what Razorpay actually signed, so that shortcut is
// deliberately not repeated here.
const expressRazorpayWebhook = async (req, res) => {
  try {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!secret) {
      // Fail closed, not open — an unconfigured secret must never be
      // treated as "skip verification", or anyone could POST a fake
      // payment.captured event and get an order marked paid for free.
      console.error('[express.webhook] RAZORPAY_WEBHOOK_SECRET is not configured — rejecting webhook');
      return res.status(500).json({ error: 'Webhook not configured' });
    }
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body));
    const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    const sig = req.headers['x-razorpay-signature'];
    if (sig !== expected) return res.status(400).json({ error: 'Invalid signature' });

    const payload = JSON.parse(rawBody.toString('utf8'));
    if (payload.event === 'payment.captured' || payload.event === 'order.paid') {
      const payment = payload.payload?.payment?.entity;
      const order = payment && await ExpressOrder.findOne({ razorpayOrderId: payment.order_id });
      if (order && order.paymentStatus !== 'paid') {
        console.log('[Express Webhook] Reconciling stuck order', order.orderId, 'via payment.captured webhook');
        await confirmExpressPayment(order, { razorpayPaymentId: payment.id, razorpaySignature: null });
      }
    }
  } catch (err) {
    console.error('[express.webhook] Error:', err.message);
  }
  // Always 200 — Razorpay retries aggressively on anything else, and a
  // transient error here (e.g. a momentary DB blip) isn't worth triggering
  // a retry storm for; the admin manual-verify endpoint is the fallback
  // for a webhook that genuinely never reconciled.
  res.status(200).json({ received: true });
};

// ── My Orders ────────────────────────────────────────────────────────────

const getMyOrders = async (req, res) => {
  try {
    const refundSvc = require('../services/expressRefundService');
    const orders = (await ExpressOrder.find({ buyer: req.user._id }).sort({ createdAt: -1 }).lean()).map(o => ({ ...o, sourceRefundable: refundSvc.sourceRefundable(o) }));
    res.json({ success: true, orders });
  } catch (err) {
    console.error('[express.getMyOrders]', err);
    fail(res, 500, 'Failed to load your orders');
  }
};

const getMyOrder = async (req, res) => {
  try {
    const order = await ExpressOrder.findOne({ _id: req.params.orderId, buyer: req.user._id }).lean();
    if (!order) return fail(res, 404, 'Order not found');
    order.sourceRefundable = require('../services/expressRefundService').sourceRefundable(order);
    res.json({ success: true, order });
  } catch (err) {
    console.error('[express.getMyOrder]', err);
    fail(res, 500, 'Failed to load order');
  }
};

const cancelMyOrder = async (req, res) => {
  try {
    const order = await ExpressOrder.findOne({ _id: req.params.orderId, buyer: req.user._id });
    if (!order) return fail(res, 404, 'Order not found');
    if (['packed', 'out_for_delivery', 'delivered', 'cancelled'].includes(order.orderStatus)) {
      return fail(res, 400, `Order can no longer be cancelled (status: ${order.orderStatus})`);
    }
    const wasPaid = order.paymentStatus === 'paid';
    order.orderStatus = 'cancelled';
    order.cancelReason = req.body?.reason || 'Cancelled by customer';
    order.timeline.push({ status: 'cancelled', note: order.cancelReason });
    await order.save();
    if (wasPaid) notifyExpressStoreTeam(order, 'cancelled').catch(() => {});

    // Restock if payment had already gone through and stock was deducted
    if (wasPaid && !(await require('../services/expressStoreMode').isAlwaysInStock(order.store))) {
      for (const item of order.items) {
        await ExpressStoreProduct.findOneAndUpdate(
          { store: order.store, product: item.product },
          { $inc: { stockQty: item.quantity } }
        );
      }
    }

    res.json({ success: true, message: 'Order cancelled' });
  } catch (err) {
    console.error('[express.cancelMyOrder]', err);
    fail(res, 500, 'Failed to cancel order');
  }
};

// ── Wallet + refund preference ──────────────────────────────────────────
const getMyWallet = async (req, res) => {
  try {
    const ExpressWallet = require('../models/ExpressWallet');
    const w = await ExpressWallet.findOne({ user: req.user._id }).lean();
    const ExpressStore = require('../models/ExpressStore');
    const credits = (w?.storeCredits || []).filter(c => c.balance > 0);
    const names = credits.length ? await ExpressStore.find({ _id: { $in: credits.map(c => c.store) } }).select('name').lean() : [];
    const storeCredits = credits.map(c => ({ store: c.store, name: names.find(n => String(n._id) === String(c.store))?.name || 'Store', balance: c.balance }));
    res.json({ success: true, balance: w?.balance || 0, storeCredits, total: (w?.balance || 0) + storeCredits.reduce((a, c) => a + c.balance, 0), transactions: (w?.transactions || []).slice(-30).reverse() });
  } catch (err) { fail(res, 500, 'Failed to load wallet'); }
};

// Customer chooses where money goes if the store declines something.
const setRefundPreference = async (req, res) => {
  try {
    const pref = req.body.preference;
    if (!['wallet', 'source'].includes(pref)) return fail(res, 400, 'Choose wallet or original payment');
    const order = await ExpressOrder.findOne({ _id: req.params.orderId, buyer: req.user._id });
    if (!order) return fail(res, 404, 'Order not found');
    if (['delivered', 'cancelled'].includes(order.orderStatus)) return fail(res, 400, 'This order is already closed');
    order.refundPreference = pref;
    await order.save();
    res.json({ success: true, refundPreference: pref });
  } catch (err) { fail(res, 500, 'Failed to save preference'); }
};

// Customer sends a wallet-credited refund (from a declined item / cancelled order) back to the original payment.
const requestRefundToSource = async (req, res) => {
  try {
    const order = await ExpressOrder.findOne({ _id: req.params.orderId, buyer: req.user._id });
    if (!order) return fail(res, 404, 'Order not found');
    const refundSvc = require('../services/expressRefundService');
    const r = await refundSvc.moveWalletRefundToSource(order, { userId: req.user._id, razorpay: order.isDemoOrder ? null : getRazorpay() });
    res.json({ success: true, ...r, message: `₹${r.moved} is on its way back to your original payment (usually 5–7 working days).` });
  } catch (err) {
    if (err.statusCode) return fail(res, err.statusCode, err.message);
    console.error('[express.requestRefundToSource]', err);
    fail(res, 500, 'Failed to process the refund request');
  }
};

// ── GST invoice (issued on behalf of the store) ─────────────────────────
// Buyer, the store's own team, or an Express admin may view it.
const getInvoice = async (req, res) => {
  try {
    const mongoose = require('mongoose');
    const q = mongoose.isValidObjectId(req.params.orderId) ? { _id: req.params.orderId } : { orderId: req.params.orderId };
    const order = await ExpressOrder.findOne(q);
    if (!order) return fail(res, 404, 'Order not found');
    const isBuyer = String(order.buyer) === String(req.user._id);
    const isAdmin = req.user.role === 'superAdmin' || (req.user.role === 'admin' && (req.user.permissions || []).includes('express'));
    let allowed = isBuyer || isAdmin;
    if (!allowed) {
      const ExpressStoreManager = require('../models/ExpressStoreManager');
      allowed = !!(await ExpressStoreManager.findOne({ user: req.user._id, store: order.store, isActive: true }).select('_id').lean());
    }
    if (!allowed) return fail(res, 403, 'Not allowed');
    if (order.paymentStatus !== 'paid') return fail(res, 400, 'Invoice is available after payment');
    const { getOrIssueInvoice } = require('../utils/expressInvoice');
    const invoice = await getOrIssueInvoice(order);
    if (!invoice) return fail(res, 404, order.orderStatus === 'cancelled' ? 'No invoice — this order was cancelled and fully refunded' : 'Invoice not available');
    // Every wallet movement for this order (money used, refunds for declined items) so the invoice accounts for all of it
    let walletTransactions = [];
    try {
      const w = await require('../models/ExpressWallet').findOne({ user: order.buyer }).select('transactions').lean();
      walletTransactions = (w?.transactions || []).filter(t => String(t.orderRef) === String(order._id) || t.orderId === order.orderId)
        .map(t => ({ type: t.type, category: t.category, amount: t.amount, note: t.note, at: t.at }));
    } catch { /* invoice still loads */ }
    const buyer = { name: order.deliveryAddress?.name, phone: order.deliveryAddress?.phone, addressLine: order.deliveryAddress?.addressLine, landmark: order.deliveryAddress?.landmark, city: order.deliveryAddress?.city, pincode: order.deliveryAddress?.pincode };
    res.json({ success: true, invoice, walletTransactions, buyer, deliverySlot: order.deliverySlot || null, placedAt: order.createdAt, orderId: order.orderId, orderStatus: order.orderStatus });
  } catch (err) {
    console.error('[express.getInvoice]', err);
    fail(res, 500, 'Failed to load invoice');
  }
};

module.exports = {
  clearCatalogueCache, getStoreCategories, validPrebookSlot,
  getInvoice,
  getMyWallet, setRefundPreference, requestRefundToSource,
  trackVisit,
  getStatus, getActiveBanners, findNearestStore, getCatalogue,
  listActiveStores, getStoreEta, getOnlineCatalogue, getOnlineCatalogueItem,
  getCart, addToCart, updateCartItem, clearCart,
  getQuote, createRazorpayOrder, verifyPayment, syncPayment, syncExpressPayment, reconcilePendingPayments, expressRazorpayWebhook, confirmExpressPayment, getRazorpay,
  getMyOrders, getMyOrder, cancelMyOrder,
  notifyExpressBuyer,
  notifyExpressStoreTeam,
  remindUnconfirmedOrders,
  notifyExpressItemDeclined,
};
