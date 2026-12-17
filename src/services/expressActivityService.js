// ============================================
// EXPRESS — customer activity for the Super Admin
//   users(q)  : everyone who browsed / carted / ordered in the period, one row each (last seen, stores, cart with dates, orders)
//   feed(q)   : one timeline (all users, or one user) of browsing, cart changes, and orders
// Filters: date range (IST), store, location (city / pincode), user search, event group.
// ============================================
const mongoose = require('mongoose');
const User = require('../models/User');
const ExpressActivity = require('../models/ExpressActivity');
const ExpressCart = require('../models/ExpressCart');
const ExpressOrder = require('../models/ExpressOrder');
const ExpressStore = require('../models/ExpressStore');

const isId = (v) => /^[a-f\d]{24}$/i.test(String(v || ''));
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const esc = (s) => String(s).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const startOf = (v) => new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00.000+05:30` : v);
const endOf = (v) => new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T23:59:59.999+05:30` : v);
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const GROUPS = { browsing: ['page_view', 'product_view', 'search'], cart: ['cart_set', 'cart_remove', 'cart_clear', 'in_cart'], checkout: ['checkout_view'], orders: ['order_placed', 'order_update'] };
const LABELS = { page_view: 'Visited a page', product_view: 'Viewed a product', search: 'Searched', cart_set: 'Changed cart', cart_remove: 'Removed from cart', cart_clear: 'Cleared cart', checkout_view: 'Opened checkout', in_cart: 'Item sitting in cart', order_placed: 'Placed an order', order_update: 'Order update' };

function range(q) {
  const from = q.from ? startOf(q.from) : new Date(Date.now() - 7 * 86400000);
  const to = q.to ? endOf(q.to) : new Date();
  return { from, to };
}

/** user ids implied by search / location filters (null = no restriction) */
async function scopeUsers(q) {
  let ids = null; const cut = (list) => { ids = ids ? ids.filter(u => list.some(i => String(i) === String(u))) : list; };
  if (q.userId) { if (!isId(q.userId)) return []; cut([oid(q.userId)]); }
  if (q.search && String(q.search).trim()) { const rx = new RegExp(esc(q.search), 'i'); cut((await User.find({ $or: [{ name: rx }, { phone: rx }, { email: rx }] }).select('_id').limit(500).lean()).map(u => u._id)); }
  if (q.location && String(q.location).trim()) {
    const rx = new RegExp(esc(q.location), 'i');
    const [a, b] = await Promise.all([
      User.find({ $or: [{ 'addresses.city': rx }, { 'addresses.pincode': rx }, { 'addresses.addressLine1': rx }] }).select('_id').limit(1000).lean(),
      ExpressOrder.distinct('buyer', { $or: [{ 'deliveryAddress.city': rx }, { 'deliveryAddress.pincode': rx }, { 'deliveryAddress.addressLine': rx }] }),
    ]);
    cut([...a.map(u => u._id), ...b]);
  }
  return ids;
}

async function users(q = {}) {
  const { from, to } = range(q);
  const scope = await scopeUsers(q);
  if (scope && !scope.length) return { users: [], from, to };
  const storeId = isId(q.store) ? oid(q.store) : null;
  const actMatch = { createdAt: { $gte: from, $lte: to }, ...(storeId ? { store: storeId } : {}), ...(scope ? { user: { $in: scope } } : {}) };
  const [acts, carts] = await Promise.all([
    ExpressActivity.aggregate([{ $match: actMatch }, { $group: { _id: '$user', events: { $sum: 1 }, last: { $max: '$createdAt' }, first: { $min: '$createdAt' }, stores: { $addToSet: '$store' },
      pages: { $sum: { $cond: [{ $eq: ['$type', 'page_view'] }, 1, 0] } }, views: { $sum: { $cond: [{ $eq: ['$type', 'product_view'] }, 1, 0] } }, searches: { $sum: { $cond: [{ $eq: ['$type', 'search'] }, 1, 0] } } } }, { $sort: { last: -1 } }, { $limit: 500 }]),
    ExpressCart.find({ 'items.0': { $exists: true }, updatedAt: { $gte: from, $lte: to }, ...(storeId ? { store: storeId } : {}), ...(scope ? { user: { $in: scope } } : {}) }).limit(500).lean(),
  ]);
  const ids = [...new Set([...acts.map(a => String(a._id)), ...carts.map(c => String(c.user))])];
  if (!ids.length) return { users: [], from, to };
  const [us, orders, stores] = await Promise.all([
    User.find({ _id: { $in: ids } }).select('name phone email addresses createdAt').lean(),
    ExpressOrder.aggregate([{ $match: { buyer: { $in: ids.map(oid) }, createdAt: { $gte: from, $lte: to }, orderStatus: { $ne: 'cancelled' }, ...(storeId ? { store: storeId } : {}) } }, { $group: { _id: '$buyer', n: { $sum: 1 }, total: { $sum: '$pricing.total' }, last: { $max: '$createdAt' } } }]),
    ExpressStore.find({}).select('name').lean(),
  ]);
  const sName = new Map(stores.map(s => [String(s._id), s.name])); const uMap = new Map(us.map(u => [String(u._id), u]));
  const aMap = new Map(acts.map(a => [String(a._id), a])); const cMap = new Map(carts.map(c => [String(c.user), c])); const oMap = new Map(orders.map(o => [String(o._id), o]));
  const rows = ids.map(id => {
    const u = uMap.get(id) || {}, a = aMap.get(id), c = cMap.get(id), o = oMap.get(id);
    const addr = (u.addresses || []).find(x => x.isDefault) || (u.addresses || [])[0] || {};
    const items = (c?.items || []).map(i => ({ name: i.name, quantity: i.quantity, unit: i.unit, price: i.price, addedAt: i.addedAt }));
    const lastAt = [a?.last, c?.updatedAt, o?.last].filter(Boolean).sort((x, y) => new Date(y) - new Date(x))[0];
    return { userId: id, name: u.name || 'Customer', phone: u.phone || '', email: u.email || '', city: addr.city || '', pincode: addr.pincode || '',
      stores: [...new Set([...(a?.stores || []).filter(Boolean).map(String), ...(c ? [String(c.store)] : [])])].map(s => sName.get(s)).filter(Boolean),
      lastAt, firstAt: a?.first || null, events: a?.events || 0, pageViews: a?.pages || 0, productViews: a?.views || 0, searches: a?.searches || 0,
      cart: items.length ? { storeName: sName.get(String(c.store)) || '', itemCount: items.length, value: r2(items.reduce((s, i) => s + i.price * i.quantity, 0)), updatedAt: c.updatedAt, items } : null,
      orders: o ? { count: o.n, total: r2(o.total), last: o.last } : null };
  }).filter(r => q.hasCart === '1' ? r.cart : true).sort((x, y) => new Date(y.lastAt || 0) - new Date(x.lastAt || 0));
  return { users: rows, from, to };
}

async function feed(q = {}) {
  const { from, to } = range(q);
  const scope = await scopeUsers(q);
  if (scope && !scope.length) return { events: [] };
  const storeId = isId(q.store) ? oid(q.store) : null;
  const before = q.before ? new Date(q.before) : null; const limit = Math.min(Number(q.limit) || 60, 200);
  const wanted = new Set(String(q.group || '').split(',').filter(g => GROUPS[g]).flatMap(g => GROUPS[g])); const all = !wanted.size;
  const want = (t) => all || wanted.has(t);
  const win = { $gte: from, $lte: before && before < to ? before : to };
  const userF = scope ? { $in: scope } : undefined;
  const sNames = new Map((await ExpressStore.find({}).select('name').lean()).map(s => [String(s._id), s.name]));
  const ev = [];
  const actTypes = [...GROUPS.browsing, ...GROUPS.cart, ...GROUPS.checkout].filter(t => want(t) && t !== 'in_cart');
  if (actTypes.length) {
    (await ExpressActivity.find({ createdAt: win, type: { $in: actTypes }, ...(storeId ? { store: storeId } : {}), ...(userF ? { user: userF } : {}) }).sort({ createdAt: -1 }).limit(limit).lean())
      .forEach(a => ev.push({ at: a.createdAt, type: a.type, user: String(a.user), store: sNames.get(String(a.store)) || '', detail: a.name || a.query || a.page || '', quantity: a.quantity }));
  }
  if (want('in_cart')) {
    (await ExpressCart.find({ 'items.0': { $exists: true }, ...(storeId ? { store: storeId } : {}), ...(userF ? { user: userF } : {}) }).limit(300).lean())
      .forEach(c => c.items.filter(i => i.addedAt && i.addedAt >= win.$gte && i.addedAt <= win.$lte).forEach(i => ev.push({ at: i.addedAt, type: 'in_cart', user: String(c.user), store: sNames.get(String(c.store)) || '', detail: i.name, quantity: i.quantity })));
  }
  if (want('order_placed') || want('order_update')) {
    (await ExpressOrder.find({ createdAt: win, paymentStatus: 'paid', ...(storeId ? { store: storeId } : {}), ...(userF ? { buyer: userF } : {}) }).sort({ createdAt: -1 }).limit(limit).select('buyer store orderId pricing orderStatus createdAt').lean())
      .forEach(o => ev.push({ at: o.createdAt, type: 'order_placed', user: String(o.buyer), store: sNames.get(String(o.store)) || '', detail: `${o.orderId} · ₹${o.pricing?.total}` }));
  }
  const uids = [...new Set(ev.map(e => e.user))];
  const us = await User.find({ _id: { $in: uids } }).select('name phone').lean(); const uMap = new Map(us.map(u => [String(u._id), u]));
  const out = ev.sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, limit).map(e => ({ ...e, label: LABELS[e.type], userName: uMap.get(e.user)?.name || 'Customer', phone: uMap.get(e.user)?.phone || '' }));
  return { events: out, next: out.length === limit ? out[out.length - 1].at : null };
}

// fire-and-forget logging used by the cart endpoints
function log(userId, doc) { ExpressActivity.create({ user: userId, ...doc }).catch(() => {}); }

module.exports = { users, feed, log, GROUPS, LABELS };
