// Koyambedu Daily — custom order report: any date range, exclude customers, pick categories / products,
// with values and totals everywhere. Exports: Excel, PDF, text.
const KoyambeduOrder = require('../models/KoyambeduOrder');
const KoyambeduProduct = require('../models/KoyambeduProduct');
const KoyambeduCategory = require('../models/KoyambeduCategory');

const STATUSES = ['confirmed', 'packing', 'dispatched', 'delivered', 'reported', 'closed'];
const IST = 5.5 * 3600 * 1000;
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const ids = (v) => (Array.isArray(v) ? v : String(v || '').split(',')).map(s => String(s).trim()).filter(Boolean);
const dayStart = (d) => new Date(new Date(`${d}T00:00:00.000Z`).getTime() - IST);
const dayEnd = (d) => new Date(new Date(`${d}T23:59:59.999Z`).getTime() - IST);
const istDay = (d) => d ? new Date(new Date(d).getTime() + IST).toISOString().slice(0, 10) : '';
const money = (n) => `₹${(Math.round(Number(n) * 100) / 100).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

function parse(q = {}) {
  const from = String(q.from || '').slice(0, 10), to = String(q.to || q.from || '').slice(0, 10);
  const ok = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s);
  if (!ok(from) || !ok(to)) return { error: 'Pick a from and to date' };
  if (to < from) return { error: 'End date is before the start date' };
  if ((new Date(to) - new Date(from)) / 864e5 > 400) return { error: 'Please choose a range of 400 days or less' };
  const st = ids(q.statuses).filter(s => STATUSES.includes(s));
  return { f: { from, to, basis: q.basis === 'order' ? 'order' : 'delivery', excludeUsers: ids(q.excludeUsers), categories: ids(q.categories), products: ids(q.products), statuses: st.length ? st : STATUSES } };
}

async function build(q) {
  const { f, error } = parse(q); if (error) return { error };
  // categories → include sub-categories, then → product ids
  let productIds = f.products.length ? f.products : null;
  if (f.categories.length) {
    const kids = await KoyambeduCategory.find({ parent: { $in: f.categories } }).select('_id').lean();
    const catIds = [...new Set([...f.categories, ...kids.map(k => String(k._id))])];
    const inCats = (await KoyambeduProduct.find({ category: { $in: catIds } }).select('_id').lean()).map(p => String(p._id));
    productIds = productIds ? productIds.filter(p => inCats.includes(p)) : inCats;
  }
  const filter = { orderStatus: { $in: f.statuses } };
  filter[f.basis === 'order' ? 'orderTimestamp' : 'deliveryDate'] = { $gte: dayStart(f.from), $lte: dayEnd(f.to) };
  if (f.excludeUsers.length) filter.buyer = { $nin: f.excludeUsers };
  if (productIds) filter['items.product'] = { $in: productIds };
  const orders = await KoyambeduOrder.find(filter).populate('buyer', 'name phone email').sort({ deliveryDate: 1, orderTimestamp: 1 }).lean();

  const pset = productIds ? new Set(productIds) : null;
  const allPids = [...new Set(orders.flatMap(o => (o.items || []).map(i => String(i.product || ''))).filter(Boolean))];
  const prods = allPids.length ? await KoyambeduProduct.find({ _id: { $in: allPids } }).select('category').populate('category', 'name').lean() : [];
  const catOf = Object.fromEntries(prods.map(p => [String(p._id), p.category?.name || '—']));

  const lines = [], orderRows = [];
  for (const o of orders) {
    let items = 0, qtyN = 0;
    for (const it of o.items || []) {
      if (pset && !pset.has(String(it.product))) continue;
      if (it.itemStatus === 'declined') continue;
      const qty = it.itemStatus === 'pending' ? (it.quantity || it.orderedQty || 0) : (it.confirmedQty ?? it.quantity ?? 0);
      if (!(qty > 0)) continue;
      const rate = it.finalPrice ?? it.orderedPrice ?? 0, value = r2(qty * rate);
      lines.push({ date: istDay(o.deliveryDate || o.orderTimestamp), orderId: o.orderId, customer: o.buyer?.name || o.shippingAddress?.fullName || '—', phone: o.buyer?.phone || o.shippingAddress?.phone || '',
        product: it.name, category: catOf[String(it.product)] || '—', grade: it.gradeName || '', unit: it.unitLabel || it.unit || '', qty: r2(qty), rate: r2(rate), value, _buyer: String(o.buyer?._id || o.buyer || '') });
      items += value; qtyN += qty;
    }
    if (!items) continue;
    const p = o.pricing || {};
    orderRows.push({ date: istDay(o.deliveryDate || o.orderTimestamp), orderId: o.orderId, customer: o.buyer?.name || o.shippingAddress?.fullName || '—', phone: o.buyer?.phone || '', slot: o.deliverySlot || '', status: o.orderStatus,
      itemsValue: r2(items), delivery: r2(p.deliveryCharge), platform: r2(p.platformFee), packing: r2(p.packingLogisticsFee), discount: r2(p.discount), orderTotal: r2(o.pricing?.revisedTotal ?? p.total), filtered: !!productIds });
  }
  const group = (keyFn, label) => {
    const m = new Map();
    for (const l of lines) { const k = keyFn(l); const g = m.get(k) || { [label]: k, qty: 0, value: 0, orders: new Set() }; g.qty += l.qty; g.value += l.value; g.orders.add(l.orderId); m.set(k, g); }
    return [...m.values()].map(g => ({ ...g, qty: r2(g.qty), value: r2(g.value), orders: g.orders.size })).sort((a, b) => b.value - a.value);
  };
  const byProduct = (() => { const m = new Map(); for (const l of lines) { const k = `${l.product}|${l.unit}`; const g = m.get(k) || { product: l.product, category: l.category, unit: l.unit, qty: 0, value: 0, orders: new Set() }; g.qty += l.qty; g.value += l.value; g.orders.add(l.orderId); m.set(k, g); } return [...m.values()].map(g => ({ ...g, qty: r2(g.qty), value: r2(g.value), orders: g.orders.size })).sort((a, b) => b.value - a.value); })();
  const byCategory = group(l => l.category, 'category');
  const byCustomer = group(l => `${l.customer}${l.phone ? ' · ' + l.phone : ''}`, 'customer');
  const byDay = group(l => l.date, 'date').sort((a, b) => a.date.localeCompare(b.date));
  const sum = (k) => r2(orderRows.reduce((s, o) => s + o[k], 0));
  const totals = { orders: orderRows.length, customers: new Set(lines.map(l => l._buyer)).size, lines: lines.length, itemsValue: sum('itemsValue'), delivery: sum('delivery'), platform: sum('platform'), packing: sum('packing'), discount: sum('discount'), orderTotal: sum('orderTotal'), qty: r2(lines.reduce((s, l) => s + l.qty, 0)) };
  lines.forEach(l => delete l._buyer);
  return { filters: f, itemFilterApplied: !!productIds, totals, orders: orderRows, lines, byProduct, byCategory, byCustomer, byDay };
}

// ── exports ──
const title = (r) => `Koyambedu Daily — Order Report (${r.filters.from} to ${r.filters.to})`;
const sub = (r) => `${r.filters.basis === 'order' ? 'By order date' : 'By delivery date'} · ${r.filters.excludeUsers.length ? r.filters.excludeUsers.length + ' customer(s) excluded · ' : ''}${r.itemFilterApplied ? 'Selected items only · ' : ''}Generated ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`;

function toText(r) {
  const t = r.totals, L = [];
  L.push(title(r), sub(r), '');
  L.push('SUMMARY', `Orders: ${t.orders}`, `Customers: ${t.customers}`, `Items value: ${money(t.itemsValue)}`, `Delivery charges: ${money(t.delivery)}`, `Platform fees: ${money(t.platform)}`, `Packing: ${money(t.packing)}`, `Discounts: ${money(t.discount)}`, `ORDER TOTAL: ${money(t.orderTotal)}`, '');
  L.push('BY PRODUCT'); r.byProduct.forEach(p => L.push(`${p.product} (${p.category}) — ${p.qty} ${p.unit} — ${money(p.value)}`)); L.push(`TOTAL — ${t.qty} qty — ${money(t.itemsValue)}`, '');
  L.push('BY CUSTOMER'); r.byCustomer.forEach(c => L.push(`${c.customer} — ${c.orders} orders — ${money(c.value)}`)); L.push(`TOTAL — ${money(t.itemsValue)}`, '');
  L.push('BY DAY'); r.byDay.forEach(d => L.push(`${d.date} — ${d.orders} orders — ${money(d.value)}`)); L.push(`TOTAL — ${t.orders} orders — ${money(t.itemsValue)}`, '');
  L.push('ORDERS'); r.orders.forEach(o => L.push(`${o.date} · ${o.orderId} · ${o.customer} · items ${money(o.itemsValue)} · delivery ${money(o.delivery)} · total ${money(o.orderTotal)}`)); L.push(`TOTAL — items ${money(t.itemsValue)} · delivery ${money(t.delivery)} · order total ${money(t.orderTotal)}`);
  if (r.itemFilterApplied) L.push('', 'Note: delivery/fees/order total are for the whole order; item value covers only the selected items.');
  return L.join('\n');
}

async function toXlsx(r) {
  const ExcelJS = require('exceljs'); const wb = new ExcelJS.Workbook(); wb.creator = 'Eptomart';
  const sheet = (name, cols, rows, totalRow) => {
    const ws = wb.addWorksheet(name); ws.columns = cols.map(([h, k, w, num]) => ({ header: h, key: k, width: w || 16, style: num ? { numFmt: '#,##0.00' } : {} }));
    ws.getRow(1).eachCell(c => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF16A34A' } }; });
    rows.forEach(x => ws.addRow(x));
    if (totalRow) { const tr = ws.addRow(totalRow); tr.font = { bold: true }; tr.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } }; }); }
    ws.views = [{ state: 'frozen', ySplit: 1 }];
  };
  const t = r.totals;
  const ws0 = wb.addWorksheet('Summary'); ws0.columns = [{ width: 30 }, { width: 22 }];
  ws0.addRow([title(r)]).font = { bold: true, size: 13 }; ws0.addRow([sub(r)]); ws0.addRow([]);
  [['Orders', t.orders], ['Customers', t.customers], ['Items value (₹)', t.itemsValue], ['Delivery charges (₹)', t.delivery], ['Platform fees (₹)', t.platform], ['Packing (₹)', t.packing], ['Discounts (₹)', t.discount], ['ORDER TOTAL (₹)', t.orderTotal]].forEach(x => ws0.addRow(x));
  ws0.lastRow.font = { bold: true };
  if (r.itemFilterApplied) ws0.addRow(['Note: fees and order total are whole-order values; item value covers only the selected items.']);
  sheet('By product', [['Product', 'product', 28], ['Category', 'category', 18], ['Unit', 'unit', 10], ['Qty', 'qty', 12, 1], ['Value (₹)', 'value', 16, 1], ['Orders', 'orders', 10]], r.byProduct, { product: 'TOTAL', qty: t.qty, value: t.itemsValue, orders: t.orders });
  sheet('By category', [['Category', 'category', 26], ['Qty', 'qty', 12, 1], ['Value (₹)', 'value', 16, 1], ['Orders', 'orders', 10]], r.byCategory, { category: 'TOTAL', qty: t.qty, value: t.itemsValue, orders: t.orders });
  sheet('By customer', [['Customer', 'customer', 34], ['Qty', 'qty', 12, 1], ['Value (₹)', 'value', 16, 1], ['Orders', 'orders', 10]], r.byCustomer, { customer: 'TOTAL', qty: t.qty, value: t.itemsValue, orders: t.orders });
  sheet('By day', [['Date', 'date', 14], ['Qty', 'qty', 12, 1], ['Value (₹)', 'value', 16, 1], ['Orders', 'orders', 10]], r.byDay, { date: 'TOTAL', qty: t.qty, value: t.itemsValue, orders: t.orders });
  sheet('Orders', [['Date', 'date', 12], ['Order ID', 'orderId', 18], ['Customer', 'customer', 24], ['Phone', 'phone', 14], ['Slot', 'slot', 16], ['Status', 'status', 14], ['Items value', 'itemsValue', 14, 1], ['Delivery', 'delivery', 12, 1], ['Platform', 'platform', 12, 1], ['Packing', 'packing', 12, 1], ['Discount', 'discount', 12, 1], ['Order total', 'orderTotal', 14, 1]], r.orders, { date: 'TOTAL', itemsValue: t.itemsValue, delivery: t.delivery, platform: t.platform, packing: t.packing, discount: t.discount, orderTotal: t.orderTotal });
  sheet('Item lines', [['Date', 'date', 12], ['Order ID', 'orderId', 18], ['Customer', 'customer', 24], ['Product', 'product', 26], ['Category', 'category', 16], ['Grade', 'grade', 10], ['Unit', 'unit', 8], ['Qty', 'qty', 10, 1], ['Rate (₹)', 'rate', 12, 1], ['Value (₹)', 'value', 14, 1]], r.lines, { date: 'TOTAL', qty: t.qty, value: t.itemsValue });
  return wb.xlsx.writeBuffer();
}

function toPdf(r) {
  const PDFDocument = require('pdfkit');
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 30, layout: 'landscape' }); const chunks = [];
    doc.on('data', c => chunks.push(c)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject);
    // ₹ is missing from the built-in PDF fonts → write Rs.
    const rs = (n) => `Rs. ${(Math.round(Number(n) * 100) / 100).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
    const W = doc.page.width - 60;
    const table = (head, rows, widths, total) => {
      const tot = widths.reduce((a, b) => a + b, 0), w = widths.map(x => x / tot * W);
      const row = (cells, bold, fill) => {
        const h = 16; if (doc.y + h > doc.page.height - 30) { doc.addPage(); }
        let x = 30, y = doc.y; if (fill) doc.rect(30, y, W, h).fill(fill).fillColor('#000');
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8).fillColor(fill === '#16a34a' ? '#fff' : '#000');
        cells.forEach((c, i) => { doc.text(String(c ?? ''), x + 3, y + 4, { width: w[i] - 6, height: h - 4, ellipsis: true, lineBreak: false, align: i >= cells.length - (head.numCols || 0) ? 'right' : 'left' }); x += w[i]; });
        doc.fillColor('#000'); doc.y = y + h;
      };
      row(head, true, '#16a34a'); rows.forEach(rw => row(rw, false)); if (total) row(total, true, '#fef3c7'); doc.moveDown(0.8);
    };
    const h = (t) => { if (doc.y > doc.page.height - 80) doc.addPage(); doc.font('Helvetica-Bold').fontSize(11).fillColor('#166534').text(t); doc.fillColor('#000').moveDown(0.3); };
    doc.font('Helvetica-Bold').fontSize(15).text(title(r)); doc.font('Helvetica').fontSize(8).fillColor('#555').text(sub(r)).fillColor('#000').moveDown(0.6);
    const t = r.totals;
    h('Summary');
    table(Object.assign(['Orders', 'Customers', 'Items value', 'Delivery', 'Platform', 'Packing', 'Discounts', 'Order total'], { numCols: 8 }), [[t.orders, t.customers, rs(t.itemsValue), rs(t.delivery), rs(t.platform), rs(t.packing), rs(t.discount), rs(t.orderTotal)]], [1, 1, 1.4, 1.2, 1.2, 1.2, 1.2, 1.5]);
    if (r.itemFilterApplied) { doc.font('Helvetica-Oblique').fontSize(7).text('Note: delivery/fees/order total are whole-order values; items value covers only the selected items.').moveDown(0.5); }
    h('By product'); table(Object.assign(['Product', 'Category', 'Unit', 'Qty', 'Value', 'Orders'], { numCols: 3 }), r.byProduct.map(p => [p.product, p.category, p.unit, p.qty, rs(p.value), p.orders]), [4, 2.5, 1, 1.2, 1.8, 1], ['TOTAL', '', '', t.qty, rs(t.itemsValue), t.orders]);
    h('By category'); table(Object.assign(['Category', 'Qty', 'Value', 'Orders'], { numCols: 3 }), r.byCategory.map(p => [p.category, p.qty, rs(p.value), p.orders]), [4, 1.5, 2, 1], ['TOTAL', t.qty, rs(t.itemsValue), t.orders]);
    h('By customer'); table(Object.assign(['Customer', 'Qty', 'Value', 'Orders'], { numCols: 3 }), r.byCustomer.map(p => [p.customer, p.qty, rs(p.value), p.orders]), [5, 1.5, 2, 1], ['TOTAL', t.qty, rs(t.itemsValue), t.orders]);
    h('By day'); table(Object.assign(['Date', 'Qty', 'Value', 'Orders'], { numCols: 3 }), r.byDay.map(p => [p.date, p.qty, rs(p.value), p.orders]), [3, 1.5, 2, 1], ['TOTAL', t.qty, rs(t.itemsValue), t.orders]);
    h('Orders'); table(Object.assign(['Date', 'Order', 'Customer', 'Items', 'Delivery', 'Platform', 'Packing', 'Discount', 'Total'], { numCols: 5 }), r.orders.map(o => [o.date, o.orderId, o.customer, rs(o.itemsValue), rs(o.delivery), rs(o.platform), rs(o.packing), rs(o.discount), rs(o.orderTotal)]), [1.3, 2, 3, 1.5, 1.3, 1.3, 1.2, 1.3, 1.6], ['TOTAL', '', '', rs(t.itemsValue), rs(t.delivery), rs(t.platform), rs(t.packing), rs(t.discount), rs(t.orderTotal)]);
    h('Item lines'); table(Object.assign(['Date', 'Order', 'Customer', 'Product', 'Unit', 'Qty', 'Rate', 'Value'], { numCols: 3 }), r.lines.map(l => [l.date, l.orderId, l.customer, `${l.product}${l.grade ? ' - ' + l.grade : ''}`, l.unit, l.qty, rs(l.rate), rs(l.value)]), [1.3, 2, 2.6, 3.2, 0.8, 1, 1.2, 1.5], ['TOTAL', '', '', '', '', t.qty, '', rs(t.itemsValue)]);
    doc.end();
  });
}

module.exports = { build, toText, toXlsx, toPdf, STATUSES };
