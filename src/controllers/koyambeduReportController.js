// Koyambedu Daily — custom report endpoints (admin)
const svc = require('../services/koyambeduCustomReportService');
const KoyambeduCategory = require('../models/KoyambeduCategory');
const KoyambeduProduct = require('../models/KoyambeduProduct');

// GET /admin/reports/custom?from&to&basis&excludeUsers&categories&products&statuses
exports.run = async (req, res) => {
  try {
    const r = await svc.build(req.query);
    if (r.error) return res.status(400).json({ success: false, message: r.error });
    res.json({ success: true, ...r });
  } catch (e) { console.error('[customReport.run]', e); res.status(500).json({ success: false, message: 'Could not build the report' }); }
};

// GET /admin/reports/custom/export?format=xlsx|pdf|txt&…same filters
exports.exportFile = async (req, res) => {
  try {
    const r = await svc.build(req.query);
    if (r.error) return res.status(400).json({ success: false, message: r.error });
    const name = `koyambedu-orders-${r.filters.from}_to_${r.filters.to}`;
    const fmt = String(req.query.format || 'xlsx');
    if (fmt === 'pdf') { const b = await svc.toPdf(r); res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${name}.pdf"` }); return res.send(b); }
    if (fmt === 'txt') { res.set({ 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}.txt"` }); return res.send(svc.toText(r)); }
    const b = await svc.toXlsx(r);
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${name}.xlsx"` });
    res.send(Buffer.from(b));
  } catch (e) { console.error('[customReport.export]', e); res.status(500).json({ success: false, message: 'Could not export the report' }); }
};

// GET /admin/reports/custom/options?q= → categories (all) + product matches
exports.options = async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const cats = await KoyambeduCategory.find({}).select('name parent').sort({ name: 1 }).lean();
    const products = q.length >= 2 ? await KoyambeduProduct.find({ name: new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') }).select('name unit').limit(15).lean() : [];
    res.json({ success: true, categories: cats.map(c => ({ _id: c._id, name: c.name, parent: c.parent || null })), products: products.map(p => ({ _id: p._id, name: p.name, unit: p.unit })) });
  } catch (e) { res.status(500).json({ success: false, message: 'Failed to load options' }); }
};
