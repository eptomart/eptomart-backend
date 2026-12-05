// Express bulk upload — restricted to the super admin account(s) in BULK_UPLOAD_PHONES (default 6383353101).
const multer = require('multer');
const KoyambeduProduct = require('../models/KoyambeduProduct');
const ExpressProduct = require('../models/ExpressProduct');
const ExpressStore = require('../models/ExpressStore');
const ExpressStoreProduct = require('../models/ExpressStoreProduct');
const ExpressCategory = require('../models/ExpressCategory');
const catRx = (n) => new RegExp(`^${String(n).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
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
    // Tamil + Tanglish names: AI fills the blanks (Koyambedu-matched rows keep their own Koyambedu names)
    let aiNames = 0;
    if (String(req.body.aiNames) !== 'false') aiNames = await svc.fillNamesWithAI(rows.filter(r => r.action !== 'koyambedu'), require('../utils/claudeApi').callClaude);
    const have = new Set((await ExpressCategory.find({ store: storeId, isActive: true }).select('name').lean()).map(c => c.name.toLowerCase()));
    const newCategories = [...new Set(rows.filter(r => r.action !== 'koyambedu' && r.category).map(r => r.category.trim()))].filter(c => !have.has(c.toLowerCase()));
    const c = (a) => rows.filter(r => r.action === a).length;
    res.json({ success: true, store: store.name, rows, newCategories, aiNames, stats: { total: rows.length, koyambedu: c('koyambedu'), update: c('update'), create: c('create') } });
  } catch (e) {
    console.error('[bulkUpload.parse]', e.message);
    res.status(e.statusCode || 500).json({ success: false, message: e.statusCode ? e.message : `Could not read the file: ${e.message}` });
  }
};

// POST /express/admin/bulk-upload/apply { storeId, goLive, stockMode, rows:[{action, name, category, unit, cost, price, mrp, stock, minQty, maxQty, description, koyambeduProductId?, existingId?}] }
exports.apply = async (req, res) => {
  const { upsertOnlineListing, ensureAdminCategory, descriptionSystem } = require('./expressAdminController')._bulk;
  try {
    const { storeId, rows, goLive = true, stockMode = 'add', aiDescriptions = false } = req.body || {};
    const store = storeId && await ExpressStore.findById(storeId).select('name').lean();
    if (!store) return res.status(400).json({ success: false, message: 'Choose the Express store' });
    if (!Array.isArray(rows) || !rows.length) return res.status(400).json({ success: false, message: 'Nothing to upload' });
    const results = []; const tally = { koyambedu: 0, update: 0, create: 0, skipped: 0, failed: 0, described: 0 };
    const createdCats = new Set();
    // category for this store: reuse a matching one (case-insensitive) or create it
    const ensureCat = async (name) => {
      const n = String(name || '').trim(); if (!n) return null;
      const had = await ExpressCategory.findOne({ store: storeId, name: catRx(n) }).select('name').lean();
      const saved = await ensureAdminCategory(storeId, n);
      if (!had && saved) createdCats.add(saved);
      return saved;
    };
    // Optional: write a description with AI for NEW products that came without one (best effort, never blocks the upload)
    let aiLeft = 150;
    const aiDescribe = async (r, unit) => {
      if (!aiDescriptions || aiLeft <= 0) return '';
      aiLeft--;
      try {
        const { callClaude } = require('../utils/claudeApi');
        const out = await callClaude({ system: descriptionSystem, max_tokens: 150, temperature: 0.75,
          messages: [{ role: 'user', content: [`Product name: ${r.name}`, r.category ? `Category: ${r.category}` : null, `Sold by: ${unit}`].filter(Boolean).join('\n') }] });
        const t = String(out.text || '').trim(); if (t) tally.described++; return t;
      } catch (_) { return ''; }
    };
    // Only touch a product's min/max selling quantity when the file provides one
    const limits = (r) => { const o = {}; if (Number(r.minQty) > 0) o.minOrderQty = Number(r.minQty); if (Number(r.maxQty) > 0) o.maxOrderQty = Number(r.maxQty); return o; };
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
          if (productId && Object.keys(limits(r)).length) await ExpressProduct.updateOne({ _id: productId }, { $set: limits(r) });
          tally.koyambedu++;
        } else if (r.action === 'update') {
          if (!r.existingId) throw new Error('Existing product missing');
          const p = await ExpressProduct.findOne({ _id: r.existingId, koyambeduProduct: { $exists: false } }).lean();
          if (!p) throw new Error('Product not found');
          await upsertOnlineListing(storeId, { expressProductId: p._id }, { isEnabled: !!goLive, price: price ?? undefined, mrp, procurementBaseCost: cost ?? undefined }, req.user._id);
          if (Object.keys(limits(r)).length) await ExpressProduct.updateOne({ _id: p._id }, { $set: limits(r) });
          if (String(r.category || '').trim() && p.ownerStore && String(p.ownerStore) === String(storeId)) await ExpressProduct.updateOne({ _id: p._id }, { $set: { category: await ensureCat(r.category) } });
          { const nm = {}; if (String(r.nameTamil || '').trim()) nm.nameTamil = String(r.nameTamil).trim(); if (String(r.nameTanglish || '').trim()) nm.nameTanglish = String(r.nameTanglish).trim(); if (Object.keys(nm).length) await ExpressProduct.updateOne({ _id: p._id }, { $set: nm }); }
          productId = p._id; tally.update++;
        } else { // create — a new product that belongs to THIS store only
          const useCost = cost ?? price; if (useCost == null) throw new Error('Cost or price is required for a new product');
          if (cost == null) note = 'cost assumed = selling price';
          const unit = svc.toUnit(r.unit) || 'kg';
          const desc = (r.description && String(r.description).trim()) || await aiDescribe(r, unit);
          const doc = { name: label, nameTamil: String(r.nameTamil || '').trim(), nameTanglish: String(r.nameTanglish || '').trim(), description: desc || '', unit, isWeightBased: ['kg', 'gram'].includes(unit), procurementBaseCost: useCost, ownerStore: storeId,
            category: (await ensureCat(r.category)) || null };
          if (r.minQty > 0) doc.minOrderQty = Number(r.minQty); if (r.maxQty > 0) doc.maxOrderQty = Number(r.maxQty);
          const p = await ExpressProduct.create(doc);
          await upsertOnlineListing(storeId, { expressProductId: p._id }, { isEnabled: !!goLive, price: price ?? undefined, mrp }, req.user._id);
          productId = p._id; tally.create++;
        }
        // The product must exist in THIS store (availability + stock row) or it can't be added to a cart or sold at the counter.
        if (productId) {
          const upd = { $setOnInsert: { store: storeId, product: productId } };
          upd.$set = { isAvailable: true, ...(price != null && Number.isFinite(price) && price >= 0 ? { priceOverride: price } : {}) };   // counter price follows the upload
          await ExpressStoreProduct.findOneAndUpdate({ store: storeId, product: productId }, upd, { upsert: true });
        }
        const stock = r.stock != null && r.stock !== '' ? Number(r.stock) : null;
        if (productId && stock != null && Number.isFinite(stock) && stock >= 0 && (stock > 0 || stockMode === 'set')) {
          const prev = (await ExpressStoreProduct.findOne({ store: storeId, product: productId }).select('stockQty').lean())?.stockQty || 0;
          const upd = stockMode === 'set' ? { $set: { stockQty: stock } } : { $inc: { stockQty: stock } };
          const sp = await ExpressStoreProduct.findOneAndUpdate({ store: storeId, product: productId }, { ...upd, $setOnInsert: { store: storeId, product: productId } }, { new: true, upsert: true });
          await ExpressStockLog.create({ store: storeId, product: productId, type: 'addition', qty: Math.abs(sp.stockQty - prev), previousQty: prev, newQty: sp.stockQty, reason: 'Bulk upload', actorType: 'admin', actorName: req.user?.name || 'Admin' }).catch(() => {});
        }
        results.push({ name: label, status: r.action, note });
      } catch (e) { tally.failed++; results.push({ name: label, status: 'failed', error: e.message }); }
    }
    try { require('../utils/ttlCache').invalidate(`express:cat:${storeId}`); } catch { /* ignore */ }
    res.json({ success: true, store: store.name, tally, categoriesCreated: [...createdCats], results });
  } catch (e) { console.error('[bulkUpload.apply]', e); res.status(500).json({ success: false, message: 'Bulk upload failed' }); }
};

// GET /express/admin/bulk-upload/koyambedu-search?q=
exports.searchKoyambedu = async (req, res) => {
  const q = String(req.query.q || '').trim(); if (q.length < 2) return res.json({ success: true, products: [] });
  const rows = await KoyambeduProduct.find({ isActive: true, name: new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') }).select('name unit currentPrice').limit(12).lean();
  res.json({ success: true, products: rows.map(p => ({ _id: p._id, name: p.name, unit: p.unit, price: p.currentPrice })) });
};

// GET /express/admin/bulk-upload/template — an Excel template (with sample rows and notes) to download or share
exports.template = async (req, res) => {
  try {
    const ExcelJS = require('exceljs'); const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Products');
    const cols = [['Product Name', 26], ['Tamil Name', 18], ['Tanglish Name', 18], ['Category', 18], ['Unit', 10], ['Minimum Selling Quantity', 14], ['Maximum Selling Quantity', 14], ['AI Description', 36], ['Actual Price', 12], ['Discounted Price', 14], ['Cost', 10], ['Stock', 10]];
    ws.columns = cols.map(([header, width]) => ({ header, width }));
    ws.getRow(1).eachCell(c => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF16A34A' } }; c.alignment = { wrapText: true, vertical: 'middle' }; });
    ws.getRow(1).height = 32; ws.views = [{ state: 'frozen', ySplit: 1 }];
    ws.addRow(['Tomato', 'தக்காளி', 'thakkali', 'Vegetables', 'kg', 1, 10, 'Fresh country tomato', 40, 35, 28, 50]);
    ws.addRow(['Soap Bar', '', '', 'Personal Care', 'piece', 1, 5, '', 30, 25, 20, 12]);
    const help = wb.addWorksheet('How to fill');
    help.columns = [{ width: 28 }, { width: 90 }];
    [['Product Name', 'Required. Looked up in Koyambedu Daily first; if not found a new product is created for the chosen store.'],
     ['Tamil Name / Tanglish Name', 'Optional. Leave blank and AI will fill them in when you preview the file.'],
     ['Category', 'Optional. Created for the store automatically if it does not exist.'],
     ['Unit', 'kg, gram, piece, bunch, litre or dozen.'],
     ['Minimum / Maximum Selling Quantity', 'Optional. Smallest and largest quantity a customer can order.'],
     ['AI Description', 'Optional. Leave blank to have AI write one for new products.'],
     ['Actual Price', 'The price shown struck-through (MRP). Must be higher than the Discounted Price.'],
     ['Discounted Price', 'The selling price customers pay.'],
     ['Cost', 'Your buying cost per unit. If blank for a new product, the selling price is used.'],
     ['Stock', 'Opening stock to add to the store.']].forEach(r => help.addRow(r));
    help.getColumn(1).font = { bold: true };
    const buf = await wb.xlsx.writeBuffer();
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="express-bulk-upload-template.xlsx"' });
    res.send(Buffer.from(buf));
  } catch (e) { console.error('[bulkUpload.template]', e); res.status(500).json({ success: false, message: 'Could not build the template' }); }
};

// PATCH /express/admin/stores/:storeId/always-in-stock { enabled } — only the authorised super admin
exports.setAlwaysInStock = async (req, res) => {
  try {
    const enabled = !!req.body?.enabled;
    const st = await ExpressStore.findByIdAndUpdate(req.params.storeId, { $set: { alwaysInStock: enabled } }, { new: true }).select('name alwaysInStock').lean();
    if (!st) return res.status(404).json({ success: false, message: 'Store not found' });
    const mode = require('../services/expressStoreMode'); mode.clearModeCache(req.params.storeId);
    try { require('../utils/ttlCache').invalidate('express:cat:'); } catch { /* ignore */ }
    res.json({ success: true, store: { _id: st._id, name: st.name, alwaysInStock: st.alwaysInStock } });
  } catch (e) { console.error('[alwaysInStock]', e); res.status(500).json({ success: false, message: 'Could not update the store' }); }
};

// POST /express/admin/bulk-upload/repair { storeId } — products uploaded earlier that never got a store stock row
// (so they could not be added to a cart or sold at the counter) are linked to the store now. Stock stays 0 until topped up.
exports.repair = async (req, res) => {
  try {
    const storeId = req.body?.storeId; if (!storeId) return res.status(400).json({ success: false, message: 'Choose a store' });
    const ExpressOnlineListing = require('../models/ExpressOnlineListing');
    const listings = await ExpressOnlineListing.find({ store: storeId, product: { $ne: null } }).select('product price').lean();
    let fixed = 0;
    for (const l of listings) {
      const r = await ExpressStoreProduct.updateOne({ store: storeId, product: l.product }, { $setOnInsert: { store: storeId, product: l.product, isAvailable: true, ...(l.price != null ? { priceOverride: l.price } : {}) } }, { upsert: true });
      if (r.upsertedCount || r.upserted) fixed++;
    }
    res.json({ success: true, checked: listings.length, fixed });
  } catch (e) { console.error('[bulkUpload.repair]', e); res.status(500).json({ success: false, message: 'Repair failed' }); }
};
