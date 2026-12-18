// ============================================
// ADMIN — coupon filters, "who used it", bulk actions
// ============================================
const EptoFreshCoupon = require('../models/EptoFreshCoupon');
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const fail = (res, s, m) => res.status(s).json({ success: false, message: m });

// One filter shape used by the list AND by "delete everything matching" so they can never disagree.
function buildFilter(q = {}) {
  const f = {}; const and = [];
  const now = new Date();
  if (q.status) f.requestStatus = q.status;
  if (q.platform) f.platformRestriction = q.platform;
  if (q.q) { const r = new RegExp(esc(String(q.q).trim()), 'i'); and.push({ $or: [{ code: r }, { description: r }, { assignedSellerName: r }] }); }
  switch (q.state) {
    case 'live':     f.isActive = true; f.validTo = { $gte: now }; f.validFrom = { $lte: now }; and.push({ $expr: { $lt: ['$usedCount', '$maxUsage'] } }); break;
    case 'expired':  f.validTo = { $lt: now }; break;
    case 'inactive': f.isActive = false; break;
    case 'used_up':  and.push({ $expr: { $gte: ['$usedCount', '$maxUsage'] } }); break;
    case 'used':     f.usedCount = { $gt: 0 }; break;
    case 'unused':   f.usedCount = { $lte: 0 }; break;
    default: break;
  }
  switch (q.source) {
    case 'santa':   f.source = /^santa/; break;
    case 'welcome': f.isWelcomeOffer = true; break;
    case 'personal': f.assignedUser = { $ne: null }; break;
    case 'seller':  f.requestedBy = { $ne: null }; break;
    case 'manual':  f.source = { $in: [null, ''] }; f.requestedBy = null; f.assignedUser = null; break;
    default: break;
  }
  if (q.createdFrom || q.createdTo) {
    f.createdAt = {};
    if (q.createdFrom) f.createdAt.$gte = new Date(`${q.createdFrom}T00:00:00`);
    if (q.createdTo)   f.createdAt.$lte = new Date(`${q.createdTo}T23:59:59.999`);
  }
  if (and.length) f.$and = and;
  return f;
}
exports.buildFilter = buildFilter;

exports.list = async (req, res) => {
  try {
    const coupons = await EptoFreshCoupon.find(buildFilter(req.query)).sort({ createdAt: -1 }).limit(2000).lean();
    res.json({ success: true, coupons });
  } catch (e) { console.error('[coupon.list]', e.message); fail(res, 500, 'Failed to fetch coupons'); }
};

// Every order that used a code, across all verticals that record it
const SOURCES = [
  { platform: 'express',     label: 'Express',     model: () => require('../models/ExpressOrder'),     code: 'pricing.couponCode', disc: 'pricing.couponDiscount', total: 'pricing.total', status: 'orderStatus' },
  { platform: 'koyambedu',   label: 'Koyambedu',   model: () => require('../models/KoyambeduOrder'),   code: 'pricing.couponCode', disc: 'pricing.discount',       total: 'pricing.total', status: 'orderStatus' },
  { platform: 'fruitbasket', label: 'Fruit Basket', model: () => require('../models/FruitBasketOrder'), code: 'pricing.couponCode', disc: 'pricing.couponDiscount', total: 'pricing.total', status: 'orderStatus' },
  { platform: 'eptofresh',   label: 'EptoFresh',   model: () => require('../models/EptoFreshOrder'),   code: 'couponCode',         disc: 'pricing.couponDiscount', total: 'pricing.total', status: 'orderStatus' },
];
const get = (o, path) => path.split('.').reduce((a, k) => (a == null ? a : a[k]), o);
const DEAD = ['cancelled', 'payment_pending', 'failed', 'pending_payment'];

// GET /admin/redemptions?code=&platform=&q=(name/phone/order)&from=&to=&includeCancelled=1
exports.redemptions = async (req, res) => {
  try {
    const { code, platform, q, from, to, includeCancelled } = req.query;
    const codeFilter = code ? String(code).toUpperCase().trim() : null;
    const out = [];
    for (const s of SOURCES) {
      if (platform && platform !== s.platform) continue;
      let M; try { M = s.model(); } catch { continue; }
      const cond = codeFilter ? { [s.code]: codeFilter } : { [s.code]: { $nin: [null, ''], $exists: true } };
      if (from || to) { cond.createdAt = {}; if (from) cond.createdAt.$gte = new Date(`${from}T00:00:00`); if (to) cond.createdAt.$lte = new Date(`${to}T23:59:59.999`); }
      if (includeCancelled !== '1') cond[s.status] = { $nin: DEAD };
      const rows = await M.find(cond).sort({ createdAt: -1 }).limit(500).populate('buyer', 'name phone email').lean();
      for (const o of rows) out.push({
        platform: s.platform, platformLabel: s.label, orderId: o.orderId, status: get(o, s.status) || '',
        code: get(o, s.code), customer: o.buyer?.name || o.shippingAddress?.fullName || o.deliveryAddress?.fullName || '—',
        phone: o.buyer?.phone || '', discount: Number(get(o, s.disc)) || 0, total: Number(get(o, s.total)) || 0, at: o.createdAt,
      });
    }
    let list = out.sort((a, b) => new Date(b.at) - new Date(a.at));
    if (q) { const t = String(q).trim().toLowerCase(); list = list.filter(r => `${r.customer} ${r.phone} ${r.orderId} ${r.code}`.toLowerCase().includes(t)); }
    res.json({ success: true, count: list.length, totalDiscount: Math.round(list.reduce((s, r) => s + r.discount, 0) * 100) / 100, redemptions: list.slice(0, 500) });
  } catch (e) { console.error('[coupon.redemptions]', e.message); fail(res, 500, 'Failed to load redemptions'); }
};

// POST /admin/bulk-delete  { ids:[...] }  or  { filter:{...same keys as the list...}, all:true }
exports.bulkDelete = async (req, res) => {
  try {
    const { ids, filter, all } = req.body || {};
    let q;
    if (Array.isArray(ids) && ids.length) q = { _id: { $in: ids.filter(i => /^[a-f\d]{24}$/i.test(String(i))) } };
    else if (filter && typeof filter === 'object') {
      const keys = ['status', 'platform', 'q', 'state', 'source', 'createdFrom', 'createdTo'].filter(k => filter[k]);
      if (!keys.length && !all) return fail(res, 400, 'Choose some filters, or confirm deleting everything.');
      q = buildFilter(filter);
    } else return fail(res, 400, 'Nothing selected');
    const r = await EptoFreshCoupon.deleteMany(q);
    res.json({ success: true, deleted: r.deletedCount || 0 });
  } catch (e) { console.error('[coupon.bulkDelete]', e.message); fail(res, 500, 'Bulk delete failed'); }
};

// POST /admin/bulk-active { ids:[...], isActive }
exports.bulkActive = async (req, res) => {
  try {
    const ids = (req.body?.ids || []).filter(i => /^[a-f\d]{24}$/i.test(String(i)));
    if (!ids.length) return fail(res, 400, 'Nothing selected');
    const r = await EptoFreshCoupon.updateMany({ _id: { $in: ids } }, { $set: { isActive: !!req.body.isActive } });
    res.json({ success: true, updated: r.modifiedCount || 0 });
  } catch (e) { fail(res, 500, 'Bulk update failed'); }
};
