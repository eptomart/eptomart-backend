// Express bulk upload — restricted to the super admin account(s) in BULK_UPLOAD_PHONES (default 6383353101).
const multer = require('multer');
const KoyambeduProduct = require('../models/KoyambeduProduct');
const ExpressProduct = require('../models/ExpressProduct');
const ExpressStore = require('../models/ExpressStore');
const ExpressStoreProduct = require('../models/ExpressStoreProduct');
const ExpressStockLog = require('../models/ExpressStockLog');
const svc = require('../services/expressBulkUploadService');

const ALLOWED = () => String(process.env.BULK_UPLOAD_PHONES || '6383353101').split(',').map(s => s.replace(/\D/g, '').slice(-10)).filter(Boolean);
const isUploader = (u) => !!u && u.role === 'superAdmin' && ALLOWED().includes(String(u.phone || '').replace(/\D/g, '').slice(-10));
const bulkUploaderOnly = (req, res, next) => isUploader(req.user) ? next() : res.status(403).json({ success: false, message: 'Bulk upload is available only to the authorised super admin' });

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } }).single('file');
const uploadMiddleware = (req, res, next) => upload(req, res, (err) => err ? res.status(400).json({ success: false, message: err.code === 'LIMIT_FILE_SIZE' ? 'File is too large (max 5 MB)' : err.message }) : next());

exports.bulkUploaderOnly = bulkUploaderOnly; exports.uploadMiddleware = uploadMiddleware;
exports.access = (req, res) => res.json({ success: true, allowed: isUploader(req.user) });

// POST /express/admin/bulk-upload/parse  (multipart: file, storeId)
exports.parse = async (req, res) => {
  try {
    const { storeId } = req.body || {};
    if (!req.file) return res.status(400).json({ success: false, message: 'Choose a file' });
    const store = storeId && await ExpressStore.findById(storeId).select('name').lean();
    if (!store) return res.status(400).json({ success: false, message: 'Choose the Express store first' });
    const items = (await svc.readTable(req.file.buffer, req.file.mimetype, req.file.originalname)).slice(0, 1000);
    if (!items.length) return res.status(422).json({ success: false, message: 'No products found in this file' });
    const [kbRows, existing] = await Promise.all([
      KoyambeduProduct.find({ isActive: true }).select('name nameTamil tags unit currentPrice').lean(),
      ExpressProduct.find({ koyambeduProduct: { $exists: false }, $or: [{ ownerStore: storeId }, { ownerStore: null }] }).select('name unit ownerStore').lean(),
    ]);
    const rows = svc.classify(items, kbRows, existing);
    const c = (a) => rows.filter(r => r.action === a).length;
    res.json({ success: true, store: store.name, rows, stats: { total: rows.length, koyambedu: c('koyambedu'), update: c('update'), create: c('create') } });
  } catch (e) {
    console.error('[bulkUpload.parse]', e.message);
    res.status(e.statusCode || 500).json({ success: false, message: e.statusCode ? e.message : `Could not read the file: ${e.message}` });
  }
};

// POST /express/admin/bulk-upload/apply { storeId, goLive, stockMode, rows:[{action, name, category, unit, cost, price, mrp, stock, minQty, maxQty, description, koyambeduProductId?, existingId?}] }
exports.apply = async (req, res) => {
  const { upsertOnlineListing, ensureAdminCategory } = require('./expressAdminController')._bulk;
  try {
    const { storeId, rows, goLive = true, stockMode = 'add' } = req.body || {};
    const store = storeId && await ExpressStore.findById(storeId).select('name').lean();
    if (!store) return res.status(400).json({ success: false, message: 'Choose the Express store' });
    if (!Array.isArray(rows) || !rows.length) return res.status(400).json({ success: false, message: 'Nothing to upload' });
    const results = []; const tally = { koyambedu: 0, update: 0, create: 0, skipped: 0, failed: 0 };
    for (const r of rows.slice(0, 1000)) {
      const label = String(r.name || '').trim();
      try {
        if (r.action === 'skip' || !label) { tally.skipped++; results.push({ name: label, status: 'skipped' }); continue; }
        const price = r.price != null && r.price !== '' ? Number(r.price) : null;
        const cost = r.cost != null && r.cost !== '' ? Number(r.cost) : null;
        const mrp = r.mrp != null && r.mrp !== '' ? Number(r.mrp) : undefined;
        let productId; let note = '';
        if (r.action === 'koyambedu') {
          if (!r.koyambeduProductId) throw new Error('No Koyambedu product chosen');
          const listing = await upsertOnlineListing(storeId, { koyambeduProductId: r.koyambeduProductId }, { isEnabled: !!goLive, price: price ?? undefined, mrp, procurementBaseCost: cost ?? undefined }, req.user._id);
          productId = listing.product;
          if (!productId) { const p = await ExpressProduct.findOne({ koyambeduProduct: r.koyambeduProductId }).select('_id').lean(); productId = p?._id; }
          tally.koyambedu++;
        } else if (r.action === 'update') {
          if (!r.existingId) throw new Error('Existing product missing');
          const p = await ExpressProduct.findOne({ _id: r.existingId, koyambeduProduct: { $exists: false } }).lean();
          if (!p) throw new Error('Product not found');
          await upsertOnlineListing(storeId, { expressProductId: p._id }, { isEnabled: !!goLive, price: price ?? undefined, mrp, procurementBaseCost: cost ?? undefined }, req.user._id);
          productId = p._id; tally.update++;
        } else { // create — a new product that belongs to THIS store only
          const useCost = cost ?? price; if (useCost == null) throw new Error('Cost or price is required for a new product');
          if (cost == null) note = 'cost assumed = selling price';
          const unit = svc.toUnit(r.unit) || 'kg';
          const doc = { name: label, description: r.description || '', unit, isWeightBased: ['kg', 'gram'].includes(unit), procurementBaseCost: useCost, ownerStore: storeId,
            category: (await ensureAdminCategory(storeId, r.category)) || null };
          if (r.minQty > 0) doc.minOrderQty = Number(r.minQty); if (r.maxQty > 0) doc.maxOrderQty = Number(r.maxQty);
          const p = await ExpressProduct.create(doc);
          await upsertOnlineListing(storeId, { expressProductId: p._id }, { isEnabled: !!goLive, price: price ?? undefined, mrp }, req.user._id);
          productId = p._id; tally.create++;
        }
        const stock = r.stock != null && r.stock !== '' ? Number(r.stock) : null;
        if (productId && stock != null && Number.isFinite(stock) && stock >= 0 && (stock > 0 || stockMode === 'set')) {
          const prev = (await ExpressStoreProduct.findOne({ store: storeId, product: productId }).select('stockQty').lean())?.stockQty || 0;
          const upd = stockMode === 'set' ? { $set: { stockQty: stock } } : { $inc: { stockQty: stock } };
          const sp = await ExpressStoreProduct.findOneAndUpdate({ store: storeId, product: productId }, { ...upd, $setOnInsert: { store: storeId, product: productId, isAvailable: true } }, { new: true, upsert: true });
          await ExpressStockLog.create({ store: storeId, product: productId, type: 'addition', qty: Math.abs(sp.stockQty - prev), previousQty: prev, newQty: sp.stockQty, reason: 'Bulk upload', actorType: 'admin', actorName: req.user?.name || 'Admin' }).catch(() => {});
        }
        results.push({ name: label, status: r.action, note });
      } catch (e) { tally.failed++; results.push({ name: label, status: 'failed', error: e.message }); }
    }
    try { require('../utils/ttlCache').invalidate(`express:cat:${storeId}`); } catch { /* ignore */ }
    res.json({ success: true, store: store.name, tally, results });
  } catch (e) { console.error('[bulkUpload.apply]', e); res.status(500).json({ success: false, message: 'Bulk upload failed' }); }
};

// GET /express/admin/bulk-upload/koyambedu-search?q=
exports.searchKoyambedu = async (req, res) => {
  const q = String(req.query.q || '').trim(); if (q.length < 2) return res.json({ success: true, products: [] });
  const rows = await KoyambeduProduct.find({ isActive: true, name: new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') }).select('name unit currentPrice').limit(12).lean();
  res.json({ success: true, products: rows.map(p => ({ _id: p._id, name: p.name, unit: p.unit, price: p.currentPrice })) });
};
