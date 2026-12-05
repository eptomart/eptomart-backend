// Express bulk upload: reads a text / CSV / Excel file of products and works out, for each row, whether it
// already exists in Koyambedu Daily (link it) or in this store (update it) or is new (create it for the store).
const { Readable } = require('stream');
const lists = require('./koyambeduListImportService');

const EXPRESS_UNITS = ['kg', 'gram', 'piece', 'bunch', 'litre', 'dozen'];
const UNIT_MAP = { kg: 'kg', g: 'gram', gram: 'gram', piece: 'piece', bunch: 'bunch', l: 'litre', litre: 'litre', dozen: 'dozen', box: 'piece' };
const toUnit = (u) => UNIT_MAP[lists.normUnit(u)] || (EXPRESS_UNITS.includes(String(u || '').toLowerCase()) ? String(u).toLowerCase() : '');

const HEAD = {
  name: /^(item|items|product|products|name|item name|product name|particular|particulars|vegetable|fruit|பெயர்)$/,
  category: /^(category|categories|group|type|section)$/,
  unit: /^(unit|uom|units|per)$/,
  cost: /^(cost|cost price|purchase|purchase price|procurement|buying|buying price|base cost|cp)$/,
  price: /^(price|selling|selling price|sale|sale price|rate|sp|online price|our price|discounted price|discount price|offer price|special price|final price|discounted)$/,
  mrp: /^(mrp|list price|original price|actual price|actual|slashed price|strike price|strike-through price|regular price|marked price)$/,
  stock: /^(stock|qty|quantity|opening stock|available|stock qty|inventory)$/,
  minQty: /^(min|min qty|minimum|min order|minimum order|min selling qty|min selling quantity|minimum selling qty|minimum selling quantity|min quantity|minimum quantity)$/,
  maxQty: /^(max|max qty|maximum|max order|maximum order|max selling qty|max selling quantity|maximum selling qty|maximum selling quantity|max quantity|maximum quantity)$/,
  description: /^(description|desc|details|about|ai description|product description)$/,
};
const num = (v) => { if (v == null || v === '') return null; const n = parseFloat(String(v).replace(/[₹,\s]/g, '')); return Number.isFinite(n) ? n : null; };

function rowsToItems(rows) {
  rows = rows.filter(r => r.some(c => String(c || '').trim() !== ''));
  if (!rows.length) return [];
  const hdr = rows[0].map(h => String(h || '').trim().toLowerCase());
  const idx = {}; for (const [k, re] of Object.entries(HEAD)) { const i = hdr.findIndex(h => re.test(h)); if (i !== -1) idx[k] = i; }
  const hasHeader = idx.name !== undefined || Object.keys(idx).length >= 2;
  const body = hasHeader ? rows.slice(1) : rows;
  if (!hasHeader) { idx.name = 0; if (rows.some(r => r.length > 1)) idx.stock = 1; }
  if (idx.name === undefined) idx.name = 0;
  const out = [];
  for (const r of body) {
    const cell = (k) => (idx[k] !== undefined ? String(r[idx[k]] ?? '').trim() : '');
    const rawName = cell('name'); if (!rawName) continue;
    const inline = lists.splitQty(rawName);
    const stockCell = cell('stock');
    const stockUnit = stockCell && isNaN(Number(stockCell)) ? lists.splitQty(stockCell) : null;
    const unit = toUnit(cell('unit')) || toUnit(stockUnit?.unit) || toUnit(inline.unit);
    out.push({
      name: (hasHeader && idx.stock !== undefined ? rawName : inline.name || rawName).trim(),
      category: cell('category'), unit,
      cost: num(cell('cost')), price: num(cell('price')), mrp: num(cell('mrp')),
      stock: num(stockCell) ?? stockUnit?.qty ?? inline.qty,
      minQty: num(cell('minQty')), maxQty: num(cell('maxQty')), description: cell('description'),
    });
  }
  return out;
}

async function readTable(buffer, mimetype, filename) {
  const name = String(filename || '');
  if (/\.xls$/i.test(name) && !/\.xlsx$/i.test(name)) throw Object.assign(new Error('Old .xls files are not supported — save the sheet as .xlsx or .csv'), { statusCode: 400 });
  const isText = /text\/plain/.test(mimetype) || /\.txt$/i.test(name);
  const isCsv = /csv/i.test(mimetype) || /\.csv$/i.test(name);
  if (isText) {
    const lines = buffer.toString('utf8').replace(/^﻿/, '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const delim = ['\t', '|', ';', ','].find(d => lines.slice(0, 5).some(l => l.includes(d)));
    if (!delim) return rowsToItems(lines.map(l => [l]));
    return rowsToItems(lines.map(l => l.split(delim).map(c => c.trim())));
  }
  if (isCsv || /\.xlsx$/i.test(name) || /sheet|officedocument|excel/.test(mimetype)) {
    const ExcelJS = require('exceljs'); const wb = new ExcelJS.Workbook();
    if (isCsv) await wb.csv.read(Readable.from(buffer)); else await wb.xlsx.load(buffer);
    const ws = wb.worksheets[0]; if (!ws) return [];
    const rows = []; ws.eachRow({ includeEmpty: false }, (row) => rows.push(row.values.slice(1).map(v => (v && typeof v === 'object' ? (v.text ?? v.result ?? '') : v == null ? '' : String(v)))));
    return rowsToItems(rows);
  }
  throw Object.assign(new Error('Upload a text (.txt), CSV or Excel (.xlsx) file'), { statusCode: 400 });
}

/** Decide what to do with each row. kbProducts: [{_id,name,nameTamil,tags,unit,currentPrice}], existing: [{_id,name,unit,ownerStore}] */
function classify(items, kbProducts, existing) {
  const byName = new Map(existing.map(e => [String(e.name).trim().toLowerCase(), e]));
  return items.map((it, i) => {
    const ex = byName.get(it.name.toLowerCase());
    const m = lists.matchOne(it.name, kbProducts, 3);
    let action = 'create', note = '';
    if (ex) { action = 'update'; note = 'Already in this store — price/stock will be updated'; }
    else if (m.status === 'matched') { action = 'koyambedu'; note = 'Found in Koyambedu Daily'; }
    else if (m.status === 'suggested') { action = 'create'; note = 'Similar Koyambedu product found — check'; }
    const warn = [];
    if (action === 'create' && it.cost == null && it.price == null) warn.push('Needs a cost or price');
    if (it.unit === '' && action !== 'update') warn.push('Unit missing — will use kg');
    if (it.mrp != null && it.price != null && it.mrp <= it.price) warn.push('Actual price should be higher than the discounted price to show a strike-through');
    if (it.minQty != null && it.maxQty != null && it.maxQty < it.minQty) warn.push('Max quantity is below the min quantity');
    return { id: i + 1, ...it, action, note, warn, existingId: ex ? String(ex._id) : null, match: m.match, candidates: m.candidates, matchStatus: m.status };
  });
}

module.exports = { readTable, rowsToItems, classify, toUnit, EXPRESS_UNITS };
