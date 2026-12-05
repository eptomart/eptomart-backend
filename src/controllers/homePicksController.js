// Home page "Top picks today": public resolver + Super Admin management.
const HomePick = require('../models/HomePick');
const BusinessSettings = require('../models/BusinessSettings');
const KoyambeduProduct = require('../models/KoyambeduProduct');
const ExpressOnlineListing = require('../models/ExpressOnlineListing');
const ExpressStore = require('../models/ExpressStore');
const ExpressStoreProduct = require('../models/ExpressStoreProduct');
const ExpressMarginConfig = require('../models/ExpressMarginConfig');
const { memo, clear } = require('../utils/ttlCache');

const MAX_PICKS = 20;
const NOT_LIVE = ['pending', 'rejected'];
const inWindow = (p, now) => (!p.startsAt || p.startsAt <= now) && (!p.endsAt || p.endsAt >= now);
const primaryImg = (imgs = []) => imgs.find(i => i.isPrimary)?.url || imgs[0]?.url || null;
const isId = (v) => /^[a-fA-F0-9]{24}$/.test(String(v || ''));

const getSettings = async () => {
  const s = await BusinessSettings.getSettings();
  return { enabled: !!s.homePicks?.enabled, title: s.homePicks?.title || 'Top picks today' };
};

// Pure: is this Koyambedu product sellable right now?
const koyambeduLive = (p) => !!(p && p.isActive && p.isAvailable && p.seller?.isActive && p.seller?.status === 'approved'
  && (!p.approvalStatus || p.approvalStatus === 'approved'));

// ── PUBLIC  GET /api/home-picks?storeId= ────────────────────────────────────
// storeId = the Express store the customer already selected (if any). An Express
// pick is only returned when it belongs to THAT store and the store is open.
const getPublicPicks = async (req, res) => {
  try {
    const settings = await getSettings();
    if (!settings.enabled) return res.json({ success: true, enabled: false, picks: [] });
    const storeId = isId(req.query.storeId) ? String(req.query.storeId) : null;
    const now = new Date();

    const raw = await memo('homepicks:raw', 20000, () => HomePick.find({ isActive: true }).sort({ sortOrder: 1, createdAt: 1 }).limit(MAX_PICKS).lean());
    const picks = raw.filter(p => inWindow(p, now));

    const kIds = picks.filter(p => p.kind === 'koyambedu').map(p => p.koyambeduProduct).filter(Boolean);
    const eIds = picks.filter(p => p.kind === 'express').map(p => p.expressListing).filter(Boolean);

    const [kProds, listings, cfg] = await Promise.all([
      kIds.length ? KoyambeduProduct.find({ _id: { $in: kIds } })
        .select('name nameTamil images currentPrice unit minQty gradesEnabled isActive isAvailable approvalStatus seller isSameDay isNextDay')
        .populate('seller', 'isActive status').lean() : [],
      eIds.length ? ExpressOnlineListing.find({ _id: { $in: eIds }, isEnabled: true, price: { $ne: null } })
        .populate({ path: 'koyambeduProduct', select: 'name nameTamil images' })
        .populate({ path: 'product', select: 'name unit image minOrderQty isWeightBased' }).lean() : [],
      eIds.length ? ExpressMarginConfig.findOne({ key: 'default' }).lean() : null,
    ]);
    const kById = Object.fromEntries(kProds.map(p => [String(p._id), p]));
    const lById = Object.fromEntries(listings.map(l => [String(l._id), l]));

    // Express: store state + live stock/approval
    let stores = {}, spByKey = {};
    if (storeId && listings.length) {
      const mine = listings.filter(l => String(l.store) === storeId);
      if (mine.length) {
        const st = await ExpressStore.findOne({ _id: storeId, isActive: true, isArchived: false, isPaused: { $ne: true }, onlineShopEnabled: { $ne: false } }).select('_id').lean();
        if (st) stores[storeId] = true;
        const sps = await ExpressStoreProduct.find({ store: storeId, product: { $in: mine.map(l => l.product).filter(Boolean) } }).select('product stockQty approval minQtyOverride').lean();
        spByKey = Object.fromEntries(sps.map(sp => [String(sp.product), sp]));
      }
    }
    const expressOn = !!cfg?.isEnabled;

    const out = [];
    for (const p of picks) {
      if (p.kind === 'koyambedu') {
        const k = kById[String(p.koyambeduProduct)];
        if (!koyambeduLive(k)) continue;
        out.push({
          id: String(p._id), kind: 'koyambedu', productId: String(k._id),
          name: k.name, nameTamil: k.nameTamil || '', image: primaryImg(k.images),
          price: k.currentPrice, mrp: null, discountPercent: 0, unit: k.unit,
          chip: k.isNextDay === false && k.isSameDay ? 'Today' : 'Tomorrow',
          quickAdd: !k.gradesEnabled && (k.minQty || 0) <= 1, minQty: k.minQty || 1,
        });
      } else {
        const l = lById[String(p.expressListing)];
        if (!l || !l.product || !expressOn || !storeId || String(l.store) !== storeId || !stores[storeId]) continue;
        const sp = spByKey[String(l.product._id)];
        if (!sp || NOT_LIVE.includes(sp.approval?.status) || !(sp.stockQty > 0)) continue;
        const native = !l.koyambeduProduct;
        const disp = native ? l.product : l.koyambeduProduct;
        out.push({
          id: String(p._id), kind: 'express', productId: String(l.product._id), storeId,
          name: disp?.name, nameTamil: native ? '' : (disp?.nameTamil || ''),
          image: native ? (disp?.image || null) : primaryImg(disp?.images),
          price: l.price, mrp: l.mrp && l.mrp > l.price ? l.mrp : null,
          discountPercent: l.mrp && l.mrp > l.price ? Math.round(((l.mrp - l.price) / l.mrp) * 100) : 0,
          unit: l.product.unit, chip: 'Today', quickAdd: true, minQty: (() => { const m = Number(sp.minQtyOverride ?? l.product.minOrderQty); return m > 0 ? m : (l.product.unit === 'kg' ? 0.25 : 1); })(),
        });
      }
    }
    res.json({ success: true, enabled: true, title: settings.title, picks: out.filter(x => x.name) });
  } catch (err) {
    console.error('[homePicks.public]', err.message);
    res.json({ success: true, enabled: false, picks: [] }); // never break the home page
  }
};

// ── ADMIN ───────────────────────────────────────────────────────────────────
const describe = async (picks) => {
  const kIds = picks.filter(p => p.kind === 'koyambedu').map(p => p.koyambeduProduct);
  const eIds = picks.filter(p => p.kind === 'express').map(p => p.expressListing);
  const [kp, ls] = await Promise.all([
    KoyambeduProduct.find({ _id: { $in: kIds } }).select('name images currentPrice unit').lean(),
    ExpressOnlineListing.find({ _id: { $in: eIds } })
      .populate('store', 'name').populate({ path: 'koyambeduProduct', select: 'name images' }).populate({ path: 'product', select: 'name image unit' }).lean(),
  ]);
  const kb = Object.fromEntries(kp.map(p => [String(p._id), p])), lb = Object.fromEntries(ls.map(l => [String(l._id), l]));
  return picks.map(p => {
    if (p.kind === 'koyambedu') { const k = kb[String(p.koyambeduProduct)]; return { ...p, label: k?.name || '(deleted product)', image: primaryImg(k?.images), where: 'Koyambedu Daily', price: k?.currentPrice, unit: k?.unit }; }
    const l = lb[String(p.expressListing)];
    const native = l && !l.koyambeduProduct;
    return { ...p, label: (native ? l?.product?.name : l?.koyambeduProduct?.name) || '(deleted listing)', image: native ? l?.product?.image : primaryImg(l?.koyambeduProduct?.images), where: `Express · ${l?.store?.name || 'store'}`, price: l?.price, unit: l?.product?.unit };
  });
};

const adminList = async (req, res) => {
  const [settings, picks] = await Promise.all([getSettings(), HomePick.find({}).sort({ sortOrder: 1, createdAt: 1 }).lean()]);
  res.json({ success: true, settings, picks: await describe(picks) });
};

const adminSettings = async (req, res) => {
  const { enabled, title } = req.body || {};
  const s = await BusinessSettings.getSettings();
  s.homePicks = s.homePicks || {};
  if (enabled !== undefined) s.homePicks.enabled = !!enabled;
  if (title !== undefined) s.homePicks.title = String(title).trim().slice(0, 40) || 'Top picks today';
  s.markModified('homePicks');
  await s.save();
  clear('homepicks');
  res.json({ success: true, settings: await getSettings() });
};

const adminSearch = async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json({ success: true, results: [] });
  const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const [kp, ls] = await Promise.all([
    KoyambeduProduct.find({ isActive: true, $or: [{ name: re }, { nameTamil: re }] }).select('name nameTamil images currentPrice unit').limit(12).lean(),
    ExpressOnlineListing.find({ isEnabled: true, price: { $ne: null } })
      .populate({ path: 'koyambeduProduct', select: 'name images', match: { name: re } })
      .populate({ path: 'product', select: 'name image unit', match: { name: re } })
      .populate('store', 'name').limit(200).lean(),
  ]);
  const results = [
    ...kp.map(p => ({ kind: 'koyambedu', refId: String(p._id), label: p.name, sub: 'Koyambedu Daily', image: primaryImg(p.images), price: p.currentPrice, unit: p.unit })),
    ...ls.filter(l => l.koyambeduProduct || l.product).slice(0, 12).map(l => {
      const native = !l.koyambeduProduct;
      return { kind: 'express', refId: String(l._id), label: (native ? l.product?.name : l.koyambeduProduct?.name), sub: `Express · ${l.store?.name || 'store'}`, image: native ? l.product?.image : primaryImg(l.koyambeduProduct?.images), price: l.price, unit: l.product?.unit };
    }).filter(r => r.label),
  ];
  res.json({ success: true, results });
};

const adminAdd = async (req, res) => {
  const { kind, refId } = req.body || {};
  if (!['koyambedu', 'express'].includes(kind) || !isId(refId)) return res.status(400).json({ success: false, message: 'Choose a product' });
  if (await HomePick.countDocuments() >= MAX_PICKS) return res.status(400).json({ success: false, message: `Maximum ${MAX_PICKS} picks` });
  const field = kind === 'koyambedu' ? 'koyambeduProduct' : 'expressListing';
  if (await HomePick.findOne({ kind, [field]: refId })) return res.status(409).json({ success: false, message: 'Already in the list' });
  const last = await HomePick.findOne().sort({ sortOrder: -1 }).select('sortOrder').lean();
  const pick = await HomePick.create({ kind, [field]: refId, sortOrder: (last?.sortOrder ?? -1) + 1, createdBy: req.user._id });
  clear('homepicks');
  res.status(201).json({ success: true, pick });
};

const adminReorder = async (req, res) => {
  const ids = (req.body?.ids || []).filter(isId);
  await Promise.all(ids.map((id, i) => HomePick.updateOne({ _id: id }, { $set: { sortOrder: i } })));
  clear('homepicks');
  res.json({ success: true });
};

const adminUpdate = async (req, res) => {
  const { isActive, startsAt, endsAt } = req.body || {};
  const set = {};
  if (isActive !== undefined) set.isActive = !!isActive;
  if (startsAt !== undefined) set.startsAt = startsAt ? new Date(startsAt) : null;
  if (endsAt !== undefined) set.endsAt = endsAt ? new Date(endsAt) : null;
  for (const k of ['startsAt', 'endsAt']) if (set[k] && isNaN(set[k])) return res.status(400).json({ success: false, message: 'Invalid date' });
  const p = await HomePick.findByIdAndUpdate(req.params.id, { $set: set }, { new: true }).lean();
  if (!p) return res.status(404).json({ success: false, message: 'Not found' });
  clear('homepicks');
  res.json({ success: true, pick: p });
};

const adminRemove = async (req, res) => {
  await HomePick.deleteOne({ _id: req.params.id });
  clear('homepicks');
  res.json({ success: true });
};

module.exports = { getPublicPicks, adminList, adminSettings, adminSearch, adminAdd, adminReorder, adminUpdate, adminRemove, koyambeduLive };
