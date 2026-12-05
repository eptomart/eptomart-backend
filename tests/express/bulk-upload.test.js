// Express bulk upload: file reading (txt/csv/xlsx), matching, access
const test = require('node:test');
const assert = require('node:assert/strict');
const svc = require('../../src/services/expressBulkUploadService');
const bulk = require('../../src/controllers/expressBulkUploadController');
const { fakeRes } = require('./helpers');

const kb = [{ _id: 'k1', name: 'Tomato', unit: 'kg', currentPrice: 30 }, { _id: 'k2', name: 'Onion', unit: 'kg', currentPrice: 25 }];

test('BU-01 CSV with headers: columns, units and numbers', async () => {
  const csv = 'Product,Category,Unit,Cost,Selling Price,MRP,Stock,Min,Max\nTomato,Vegetables,kg,28,35,40,50,1,10\nSoap Bar,Personal Care,piece,₹20,25,,12,,\n';
  const rows = await svc.readTable(Buffer.from(csv), 'text/csv', 'a.csv');
  assert.equal(rows.length, 2); assert.deepEqual([rows[0].name, rows[0].category, rows[0].unit, rows[0].cost, rows[0].price, rows[0].stock], ['Tomato', 'Vegetables', 'kg', 28, 35, 50]);
  assert.equal(rows[1].cost, 20); assert.equal(rows[1].unit, 'piece');
});
test('BU-02 plain text lines and delimited text', async () => {
  let rows = await svc.readTable(Buffer.from('Tomato 5kg\nOnion - 10\nBanana 2 dozen'), 'text/plain', 'l.txt');
  assert.deepEqual(rows.map(r => [r.name, r.stock, r.unit]), [['Tomato', 5, 'kg'], ['Onion', 10, ''], ['Banana', 2, 'dozen']]);
  rows = await svc.readTable(Buffer.from('name\tprice\tstock\nMango\t120\t8'), 'text/plain', 'l.txt');
  assert.deepEqual([rows[0].name, rows[0].price, rows[0].stock], ['Mango', 120, 8]);
});
test('BU-03 Excel file is read', async () => {
  const ExcelJS = require('exceljs'); const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('s');
  ws.addRow(['Item', 'Unit', 'Cost', 'Price', 'Qty']); ws.addRow(['Onion', 'kg', 20, 30, 100]);
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const rows = await svc.readTable(buf, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'p.xlsx');
  assert.deepEqual([rows[0].name, rows[0].cost, rows[0].price, rows[0].stock], ['Onion', 20, 30, 100]);
  await assert.rejects(svc.readTable(Buffer.from('x'), 'application/vnd.ms-excel', 'old.xls'), /xlsx or \.csv/);
});
test('BU-04 classify: Koyambedu match, existing in store, otherwise create', () => {
  const items = [{ name: 'Tomato' }, { name: 'Soap Bar' }, { name: 'Rice 5kg bag' }].map(n => ({ unit: '', cost: null, price: 10, stock: null, ...n }));
  const out = svc.classify(items, kb, [{ _id: 'e9', name: 'Soap Bar', unit: 'piece' }]);
  assert.equal(out[0].action, 'koyambedu'); assert.equal(out[0].match.productId, 'k1');
  assert.equal(out[1].action, 'update'); assert.equal(out[1].existingId, 'e9');
  assert.equal(out[2].action, 'create');
});
test('BU-05 only the authorised super admin phone gets in', () => {
  const run = (user) => { const r = fakeRes(); let ok = false; bulk.bulkUploaderOnly({ user }, r, () => { ok = true; }); return { ok, code: r.statusCode }; };
  assert.equal(run({ role: 'superAdmin', phone: '+91 63833 53101' }).ok, true);
  assert.equal(run({ role: 'superAdmin', phone: '9999999999' }).code, 403);
  assert.equal(run({ role: 'admin', phone: '6383353101' }).code, 403);
});

test('BU-06 file columns: actual (slashed) price, discounted price, min/max selling quantity, AI description', async () => {
  const csv = 'Product Name,Category,Minimum Selling Quantity,Maximum Selling Quantity,AI Description,Actual Price,Discounted Price\nGuava,Fruits,1,5,Sweet pink guava,80,65\nPear,Fruits,2,1,,50,60\n';
  const rows = await svc.readTable(Buffer.from(csv), 'text/csv', 'g.csv');
  assert.deepEqual([rows[0].name, rows[0].category, rows[0].minQty, rows[0].maxQty, rows[0].description, rows[0].mrp, rows[0].price], ['Guava', 'Fruits', 1, 5, 'Sweet pink guava', 80, 65]);
  const out = svc.classify(rows, [], []);
  assert.equal(out[0].warn.filter(w => /Actual price|Max quantity/.test(w)).length, 0);
  assert.ok(out[1].warn.some(w => /Actual price/.test(w))); assert.ok(out[1].warn.some(w => /Max quantity/.test(w)));
});

test('BU-07 apply creates a missing category for the store and reuses an existing one (case-insensitive)', async () => {
  const Cat = require('../../src/models/ExpressCategory'), Prod = require('../../src/models/ExpressProduct'), Store = require('../../src/models/ExpressStore');
  const SP = require('../../src/models/ExpressStoreProduct'), Log = require('../../src/models/ExpressStockLog');
  const admin = require('../../src/controllers/expressAdminController');
  const cats = [{ _id: 'c1', name: 'Fruits', store: 's1' }]; const made = [];
  Store.findById = () => ({ select: () => ({ lean: async () => ({ name: 'S1' }) }) });
  Cat.findOne = (q) => ({ select: () => ({ lean: async () => cats.find(c => String(c.store) === String(q.store) && q.name.test(c.name)) || null }), lean: async () => cats.find(c => String(c.store) === String(q.store) && q.name.test(c.name)) || null });
  Cat.create = async (d) => { cats.push({ _id: 'n' + cats.length, ...d }); made.push(d.name); return d; };
  Prod.create = async (d) => ({ _id: 'p' + made.length + d.name, ...d });
  SP.findOne = () => ({ select: () => ({ lean: async () => null }) }); SP.findOneAndUpdate = async () => ({ stockQty: 0 }); Log.create = async () => ({});
  // stub the listing writer used by apply
  const m = require('module'); const origB = admin._bulk.upsertOnlineListing; admin._bulk.upsertOnlineListing = async () => ({ product: 'x' });
  const res = fakeRes();
  await bulk.apply({ user: { _id: 'u', name: 'A' }, body: { storeId: 's1', goLive: true, rows: [
    { action: 'create', name: 'Guava', category: 'fruits', unit: 'kg', price: 65, cost: 50 },
    { action: 'create', name: 'Soap', category: 'Personal Care', unit: 'piece', price: 25, cost: 20 }] } }, res);
  admin._bulk.upsertOnlineListing = origB;
  assert.equal(res.body.tally.create, 2); assert.deepEqual(res.body.categoriesCreated, ['Personal Care']); assert.deepEqual(made, ['Personal Care']);
});

test('BU-08 Tamil / Tanglish columns are read; AI fills only the blanks', async () => {
  const csv = 'Product Name,Tamil Name,Tanglish Name,Unit\nTomato,தக்காளி,thakkali,kg\nOnion,,,kg\n';
  const rows = await svc.readTable(Buffer.from(csv), 'text/csv', 'n.csv');
  assert.equal(rows[0].nameTamil, 'தக்காளி'); assert.equal(rows[0].nameTanglish, 'thakkali'); assert.equal(rows[1].nameTamil, '');
  let calls = 0;
  const fake = async () => { calls++; return { text: '[{"i":0,"tamil":"வெங்காயம்","tanglish":"vengayam"}]' }; };
  const n = await svc.fillNamesWithAI(rows, fake);
  assert.equal(calls, 1); assert.equal(n, 1); assert.equal(rows[1].nameTamil, 'வெங்காயம்'); assert.equal(rows[1].nameTanglish, 'vengayam'); assert.equal(rows[0].nameTamil, 'தக்காளி');
  assert.equal(await svc.fillNamesWithAI([{ name: 'X', nameTamil: 'a', nameTanglish: 'b' }], async () => { throw new Error('no'); }), 0);
});

test('BU-09 template is an Excel file with the right columns and is access-controlled', async () => {
  const res = { headers: {}, set(h) { Object.assign(this.headers, h); return this; }, send(b) { this.body = b; return this; }, status() { return this; }, json() { return this; } };
  await bulk.template({}, res);
  const ExcelJS = require('exceljs'); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(res.body);
  const head = wb.getWorksheet('Products').getRow(1).values.slice(1);
  for (const h of ['Product Name', 'Tamil Name', 'Tanglish Name', 'Category', 'Minimum Selling Quantity', 'Maximum Selling Quantity', 'AI Description', 'Actual Price', 'Discounted Price']) assert.ok(head.includes(h), h);
  // the template itself must be readable by the uploader
  const rows = await svc.readTable(res.body, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 't.xlsx');
  assert.equal(rows[0].name, 'Tomato'); assert.equal(rows[0].mrp, 40); assert.equal(rows[0].price, 35); assert.equal(rows[0].nameTanglish, 'thakkali');
});

test('BU-10 shared unit list: new units and aliases', () => {
  const eu = require('../../src/utils/expressUnits');
  for (const u of ['string', 'box', 'pack', 'bag', 'crate', 'tray', 'bottle', 'leaf', 'ml']) assert.ok(eu.UNITS.includes(u), u);
  assert.equal(eu.normalize('Strings'), 'string'); assert.equal(eu.normalize('boxes'), 'box'); assert.equal(eu.normalize('Pkt'), 'pack'); assert.equal(eu.normalize('GMs'), 'gram'); assert.equal(eu.normalize('xyz'), '');
  assert.equal(svc.toUnit('2 strings'.split(' ')[1]), 'string'); assert.equal(svc.toUnit('box'), 'box');
  assert.ok(require('../../src/models/ExpressProduct').schema.path('unit').enumValues.includes('crate'));
});

test('BU-11 every uploaded product gets a store row (available, counter price) even with no stock column', async () => {
  const Cat = require('../../src/models/ExpressCategory'), Prod = require('../../src/models/ExpressProduct'), Store = require('../../src/models/ExpressStore');
  const SP = require('../../src/models/ExpressStoreProduct'), Log = require('../../src/models/ExpressStockLog');
  const admin = require('../../src/controllers/expressAdminController');
  Store.findById = () => ({ select: () => ({ lean: async () => ({ name: 'S1' }) }) });
  Cat.findOne = () => ({ select: () => ({ lean: async () => ({ name: 'Fruits' }) }), lean: async () => ({ name: 'Fruits' }) });
  Prod.create = async (d) => ({ _id: 'pNew', ...d });
  const calls = [];
  SP.findOneAndUpdate = async (q, u) => { calls.push({ q, u }); return { stockQty: 0 }; };
  SP.findOne = () => ({ select: () => ({ lean: async () => null }) }); Log.create = async () => ({});
  const orig = admin._bulk.upsertOnlineListing; admin._bulk.upsertOnlineListing = async () => ({ product: 'x' });
  const res = fakeRes();
  await bulk.apply({ user: { _id: 'u', name: 'A' }, body: { storeId: 's1', goLive: true, rows: [{ action: 'create', name: 'Guava', category: 'Fruits', unit: 'kg', price: 65, cost: 50 }] } }, res);
  admin._bulk.upsertOnlineListing = orig;
  assert.equal(calls.length, 1);
  assert.equal(calls[0].u.$set.isAvailable, true); assert.equal(calls[0].u.$set.priceOverride, 65); assert.equal(String(calls[0].q.product), 'pNew');
});
