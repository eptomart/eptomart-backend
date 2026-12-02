// A88 super-store controller (Super Admin only). Thin layer over services/a88Service.js.
const svc = require('../services/a88Service');
const { A88Item, A88Lot, A88Purchase, A88Settlement, A88Store, A88Movement, A88Bill } = require('../models/A88');

const wrap = (fn) => async (req, res) => {
  try { await fn(req, res); }
  catch (e) {
    if (e instanceof svc.A88Error) return res.status(e.status).json({ success: false, message: e.message });
    if (e.code === 11000) return res.status(409).json({ success: false, message: 'Already exists' });
    console.error('[a88]', e); res.status(500).json({ success: false, message: 'Something went wrong' });
  }
};
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Stock list with average landing cost of what is on the shelf
exports.listItems = wrap(async (req, res) => {
  const q = String(req.query.q || '').trim();
  const f = q ? { name: new RegExp(esc(q), 'i') } : {};
  if (req.query.inStock === '1') f.stockQty = { $gt: 0 };
  const items = await A88Item.find(f).sort({ name: 1 }).limit(500).lean();
  const lots = await A88Lot.find({ item: { $in: items.map(i => i._id) }, qtyLeft: { $gt: 0 } }).lean();
  const by = new Map(); const lotsBy = new Map();
  for (const l of lots) { const k = String(l.item); (lotsBy.get(k) || lotsBy.set(k, []).get(k)).push({ date: l.date, qtyLeft: Math.round(l.qtyLeft * 1000) / 1000, landing: Math.round(svc.landingOf(l) * 100) / 100, provisional: !l.settled }); }
  for (const l of lots) { const a = by.get(String(l.item)) || { v: 0, q: 0, prov: false }; a.v += l.qtyLeft * svc.landingOf(l); a.q += l.qtyLeft; if (!l.settled) a.prov = true; by.set(String(l.item), a); }
  res.json({ success: true, items: items.map(i => { const a = by.get(String(i._id)); return { ...i, landing: a?.q ? Math.round((a.v / a.q) * 100) / 100 : null, provisional: !!a?.prov, lots: (lotsBy.get(String(i._id)) || []).sort((x, y) => x.date < y.date ? -1 : 1) }; }) });
});
exports.sync = wrap(async (req, res) => res.json({ success: true, ...(await svc.syncCatalog()) }));
// Products (with grades) for the purchase form search
exports.catalog = wrap(async (req, res) => {
  const KoyambeduProduct = require('../models/KoyambeduProduct');
  const q = String(req.query.q || '').trim();
  const f = q ? { name: new RegExp(esc(q), 'i') } : {};
  const prods = await KoyambeduProduct.find(f).select('name unit stockUnit gradesEnabled grades').sort({ name: 1 }).limit(30).lean();
  res.json({ success: true, products: prods.map(p => ({ _id: p._id, name: p.name, unit: p.stockUnit || p.unit || 'kg', grades: svc.itemsForProduct(p).map(i => ({ gradeKey: i.gradeKey, name: i.name })) })) });
});

exports.listPurchases = wrap(async (req, res) => {
  const date = req.query.date || svc.istDay();
  const [purchases, settlement] = await Promise.all([A88Purchase.find({ date }).sort({ createdAt: -1 }).lean(), A88Settlement.findOne({ date }).lean()]);
  const totalKg = purchases.reduce((s, p) => s + p.weightBefore, 0);
  const totalCost = purchases.reduce((s, p) => s + p.totalCost, 0);
  res.json({ success: true, date, purchases, settlement, totalKg, totalCost });
});
exports.createPurchase = wrap(async (req, res) => {
  const p = await svc.recordPurchase({ ...req.body, productId: req.body.productId, userId: req.user?._id });
  res.status(201).json({ success: true, purchase: p });
});
exports.deletePurchase = wrap(async (req, res) => { await svc.deletePurchase(req.params.id); res.json({ success: true }); });

// Settlement preview + save
exports.previewSettlement = wrap(async (req, res) => {
  const date = req.query.date || svc.istDay();
  const purchases = await A88Purchase.find({ date }).select('weightBefore').lean();
  const totalKg = purchases.reduce((s, p) => s + p.weightBefore, 0);
  const { totalExpense, perKg } = svc.overheadPerKg(req.query, totalKg);
  res.json({ success: true, date, totalKg, totalExpense, perKg, settlement: await A88Settlement.findOne({ date }).lean(), billed: !!(await A88Bill.exists({ date })) });
});
exports.saveSettlement = wrap(async (req, res) => res.json({ success: true, settlement: await svc.settleDay({ ...req.body, userId: req.user?._id }) }));
exports.reopen = wrap(async (req, res) => { await svc.reopenDay(req.body.date); res.json({ success: true }); });

// Super stores
const cleanMobiles = (arr) => [...new Set((Array.isArray(arr) ? arr : String(arr || '').split(/[\s,]+/)).map(m => String(m).replace(/\D/g, '').slice(-10)).filter(m => /^[6-9]\d{9}$/.test(m)))];
exports.listStores = wrap(async (req, res) => {
  res.json({ success: true, stores: await A88Store.find({}).populate('expressStore', 'name').sort({ name: 1 }).lean() });
});
const _dropLinkCache = () => require('../utils/ttlCache').clear('a88:link:');
exports.createStore = wrap(async (req, res) => {
  _dropLinkCache();
  const { name, kind = 'koyambedu', expressStore } = req.body;
  if (!String(name || '').trim()) return res.status(400).json({ success: false, message: 'Name is required' });
  if (kind === 'express' && !expressStore) return res.status(400).json({ success: false, message: 'Pick the Express store to connect' });
  const mobiles = cleanMobiles(req.body.mobiles);
  if (mobiles.length) {
    const clash = await A88Store.findOne({ mobiles: { $in: mobiles } }).lean();
    if (clash) return res.status(409).json({ success: false, message: `A mobile number is already used by "${clash.name}"` });
  }
  const s = await A88Store.create({ name: name.trim(), kind, mobiles: kind === 'koyambedu' ? mobiles : [], expressStore: kind === 'express' ? expressStore : null });
  res.status(201).json({ success: true, store: s });
});
exports.updateStore = wrap(async (req, res) => {
  _dropLinkCache();
  const s = await A88Store.findById(req.params.id);
  if (!s) return res.status(404).json({ success: false, message: 'Not found' });
  if (req.body.name !== undefined) s.name = String(req.body.name).trim() || s.name;
  if (req.body.isActive !== undefined) s.isActive = !!req.body.isActive;
  if (req.body.mobiles !== undefined && s.kind === 'koyambedu') {
    const mobiles = cleanMobiles(req.body.mobiles);
    const clash = mobiles.length && await A88Store.findOne({ _id: { $ne: s._id }, mobiles: { $in: mobiles } }).lean();
    if (clash) return res.status(409).json({ success: false, message: `A mobile number is already used by "${clash.name}"` });
    s.mobiles = mobiles;
  }
  await s.save(); res.json({ success: true, store: s });
});
exports.expressStoresLite = wrap(async (req, res) => {
  const ExpressStore = require('../models/ExpressStore');
  res.json({ success: true, stores: await ExpressStore.find({}).select('name').sort({ name: 1 }).lean() });
});

// Express transfer
exports.transfer = wrap(async (req, res) => {
  const mv = await svc.transferToExpress({ partyId: req.body.partyId, lines: req.body.lines || [] });
  res.status(201).json({ success: true, movement: mv });
});

// Bills
exports.generateBills = wrap(async (req, res) => res.json({ success: true, ...(await svc.generateBills(req.body.date)) }));
exports.listBills = wrap(async (req, res) => {
  const f = {};
  if (req.query.date) f.date = req.query.date;
  if (req.query.settled === '1') f.settled = true; else if (req.query.settled === '0') f.settled = false;
  if (req.query.party) f.party = req.query.party;
  const bills = await A88Bill.find(f).sort({ date: -1, createdAt: -1 }).limit(300).lean();
  res.json({ success: true, bills, outstanding: bills.filter(b => !b.settled).reduce((s, b) => s + b.total, 0) });
});
exports.settleBill = wrap(async (req, res) => {
  const settled = req.body.settled !== false;
  const b = await A88Bill.findByIdAndUpdate(req.params.id, { settled, settledAt: settled ? new Date() : null, settledBy: settled ? req.user?._id : null, ...(req.body.note !== undefined ? { note: req.body.note } : {}) }, { new: true });
  if (!b) return res.status(404).json({ success: false, message: 'Bill not found' });
  res.json({ success: true, bill: b });
});
exports.listMovements = wrap(async (req, res) => {
  const f = {}; if (req.query.date) f.date = req.query.date;
  res.json({ success: true, movements: await A88Movement.find(f).populate('party', 'name kind').sort({ createdAt: -1 }).limit(200).lean() });
});

// Orders waiting for A88 stock (refill via a purchase, or cancel with a reason)
exports.pending = wrap(async (req, res) => res.json({ success: true, ...(await svc.listPending()) }));
exports.cancelPending = wrap(async (req, res) => { await svc.cancelBackorder(req.params.id, req.body.reason); res.json({ success: true }); });
