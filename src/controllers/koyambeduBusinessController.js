const { BusinessConfig, BusinessLead, BusinessCustomer } = require('../models/KoyambeduBusiness');
const svc = require('../services/businessService');
const User = require('../models/User');
const { notifyUser } = require('../utils/pushNotification');
const KoyambeduOrder = require('../models/KoyambeduOrder');

const hits = new Map();   // light per-IP rate limit for the public form
const tooMany = (ip) => { const now = Date.now(); const h = (hits.get(ip) || []).filter(t => now - t < 3600_000); h.push(now); hits.set(ip, h); return h.length > 5; };

// ── public ───────────────────────────────────────────────────────────────
exports.publicConfig = async (req, res) => {
  const c = await svc.getConfig();
  res.json({ success: true, enabled: !!c.enabled, bannerTitle: c.bannerTitle, bannerText: c.bannerText, bannerStyle: c.bannerStyle || 'hero' });
};

exports.submitEnquiry = async (req, res) => {
  try {
    const cfg = await svc.getConfig();
    if (!cfg.enabled) return res.status(404).json({ success: false, message: 'Business enquiries are not open right now.' });
    if (tooMany(req.ip || 'x')) return res.status(429).json({ success: false, message: 'Too many enquiries — please try again later.' });
    const b = req.body || {};
    const phone = svc.normPhone(b.phone);
    if (!String(b.contactName || '').trim() || !String(b.businessName || '').trim()) return res.status(400).json({ success: false, message: 'Please enter your name and business name.' });
    if (phone.length < 10) return res.status(400).json({ success: false, message: 'Please enter a valid 10-digit phone number.' });
    const lead = await BusinessLead.create({
      contactName: b.contactName, businessName: b.businessName, businessType: b.businessType, phone, email: b.email, city: b.city,
      gstin: b.gstin, monthlyVolume: b.monthlyVolume, message: b.message, user: req.user?._id || null,
    });
    // Notify every admin (in-app + push) and email — best effort, never blocks the customer
    setImmediate(async () => {
      try {
        const admins = await User.find({ role: { $in: ['admin', 'superAdmin'] } }).select('_id').lean();
        await Promise.all(admins.map(a => notifyUser(a._id, { title: '🏢 New business enquiry', body: `${lead.businessName} (${lead.contactName}, ${lead.phone}) wants special offers / pay on delivery`, url: '/admin/koyambedu?tab=business', tag: 'biz-lead' })));
      } catch (e) { console.warn('[KBD business] notify failed:', e.message); }
      try {
        if (process.env.EMAIL_USER && process.env.EMAIL_PASS) {
          const t = require('nodemailer').createTransport({ service: 'gmail', auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS } });
          await t.sendMail({ from: `"Eptomart Koyambedu" <${process.env.EMAIL_USER}>`, to: process.env.ADMIN_EMAIL || process.env.EMAIL_USER, subject: `🏢 Business enquiry — ${lead.businessName}`,
            text: `Business: ${lead.businessName} (${lead.businessType || '—'})\nContact: ${lead.contactName}\nPhone: ${lead.phone}\nEmail: ${lead.email || '—'}\nCity: ${lead.city || '—'}\nGSTIN: ${lead.gstin || '—'}\nMonthly volume: ${lead.monthlyVolume || '—'}\n\n${lead.message || ''}` });
        }
      } catch (e) { console.warn('[KBD business] email failed:', e.message); }
    });
    res.status(201).json({ success: true, message: 'Thank you! Our team will contact you shortly.' });
  } catch (e) { console.error('[KBD business.submit]', e.message); res.status(500).json({ success: false, message: 'Could not submit — please try again.' }); }
};

// What the logged-in customer is entitled to (drives the checkout UI; the server re-checks everything on order)
exports.myProfile = async (req, res) => {
  const c = await svc.resolveForUser(req.user);
  if (!c) return res.json({ success: true, business: null });
  res.json({ success: true, business: { businessName: c.businessName, discountType: c.discountType, discountValue: c.discountValue, maxDiscount: c.maxDiscount, minOrderValue: c.minOrderValue, payOnDelivery: !!c.payOnDelivery, podMaxOrderValue: c.podMaxOrderValue || 0 } });
};

// ── admin ────────────────────────────────────────────────────────────────
exports.adminGetConfig = async (req, res) => res.json({ success: true, config: await svc.getConfig() });
exports.adminSetConfig = async (req, res) => {
  const b = req.body || {}; const set = { updatedBy: req.user?.name || 'Admin' };
  if (b.enabled !== undefined) set.enabled = !!b.enabled;
  if (['strip', 'hero', 'tile', 'carousel', 'floating'].includes(b.bannerStyle)) set.bannerStyle = b.bannerStyle;
  if (b.bannerTitle !== undefined) set.bannerTitle = String(b.bannerTitle).trim().slice(0, 80);
  if (b.bannerText !== undefined) set.bannerText = String(b.bannerText).trim().slice(0, 160);
  const c = await BusinessConfig.findOneAndUpdate({ key: 'default' }, { $set: set }, { upsert: true, new: true, setDefaultsOnInsert: true });
  res.json({ success: true, config: c });
};

exports.adminLeads = async (req, res) => {
  const f = req.query.status ? { status: req.query.status } : {};
  const leads = await BusinessLead.find(f).sort({ createdAt: -1 }).limit(300).lean();
  res.json({ success: true, leads, newCount: await BusinessLead.countDocuments({ status: 'new' }) });
};
exports.adminUpdateLead = async (req, res) => {
  const set = {}; const b = req.body || {};
  if (['new', 'contacted', 'approved', 'rejected'].includes(b.status)) set.status = b.status;
  if (b.adminNotes !== undefined) set.adminNotes = String(b.adminNotes).slice(0, 600);
  const lead = await BusinessLead.findByIdAndUpdate(req.params.id, { $set: set }, { new: true });
  if (!lead) return res.status(404).json({ success: false, message: 'Enquiry not found' });
  res.json({ success: true, lead });
};

const cleanRules = (b) => {
  const out = {};
  if (b.discountType !== undefined) out.discountType = ['none', 'percent', 'flat'].includes(b.discountType) ? b.discountType : 'none';
  const num = (v, max) => Math.min(max, Math.max(0, Number(v) || 0));
  if (b.discountValue !== undefined) out.discountValue = num(b.discountValue, 1e6);
  if (out.discountType === 'percent' && out.discountValue > 100) out.discountValue = 100;
  if (b.maxDiscount !== undefined) out.maxDiscount = num(b.maxDiscount, 1e6);
  if (b.minOrderValue !== undefined) out.minOrderValue = num(b.minOrderValue, 1e7);
  if (b.payOnDelivery !== undefined) out.payOnDelivery = !!b.payOnDelivery;
  if (b.podMaxOrderValue !== undefined) out.podMaxOrderValue = num(b.podMaxOrderValue, 1e7);
  if (b.isActive !== undefined) out.isActive = !!b.isActive;
  if (b.notes !== undefined) out.notes = String(b.notes).slice(0, 500);
  if (b.name !== undefined) out.name = String(b.name).trim().slice(0, 80);
  if (b.businessName !== undefined) out.businessName = String(b.businessName).trim().slice(0, 120);
  return out;
};

exports.adminCustomers = async (req, res) => {
  const customers = await BusinessCustomer.find().sort({ createdAt: -1 }).lean();
  const users = await User.find({ phone: { $in: customers.map(c => new RegExp(c.phone + '$')) } }).select('phone name').lean().catch(() => []);
  res.json({ success: true, customers: customers.map(c => ({ ...c, hasAccount: users.some(u => svc.normPhone(u.phone) === c.phone) })) });
};
// Add to the list — from an enquiry (leadId) or by phone
exports.adminAddCustomer = async (req, res) => {
  try {
    const b = req.body || {}; let lead = null;
    if (b.leadId) lead = await BusinessLead.findById(b.leadId);
    const phone = svc.normPhone(b.phone || lead?.phone);
    if (phone.length < 10) return res.status(400).json({ success: false, message: 'A valid 10-digit phone number is required.' });
    if (await BusinessCustomer.exists({ phone })) return res.status(409).json({ success: false, message: 'This number is already on the business list.' });
    const cust = await BusinessCustomer.create({ phone, name: b.name || lead?.contactName || '', businessName: b.businessName || lead?.businessName || '', addedBy: req.user?.name || 'Admin', ...cleanRules(b) });
    if (lead) { lead.status = 'approved'; lead.customer = cust._id; await lead.save(); }
    res.status(201).json({ success: true, customer: cust });
  } catch (e) { console.error('[KBD business.add]', e.message); res.status(500).json({ success: false, message: 'Could not add customer' }); }
};
exports.adminUpdateCustomer = async (req, res) => {
  const c = await BusinessCustomer.findByIdAndUpdate(req.params.id, { $set: cleanRules(req.body || {}) }, { new: true });
  if (!c) return res.status(404).json({ success: false, message: 'Customer not found' });
  res.json({ success: true, customer: c });
};
exports.adminRemoveCustomer = async (req, res) => {
  await BusinessCustomer.findByIdAndDelete(req.params.id);
  res.json({ success: true });
};

// Pay-on-delivery orders: admin marks the cash as collected once delivered
exports.adminMarkCodCollected = async (req, res) => {
  const o = await KoyambeduOrder.findById(req.params.orderId);
  if (!o || o.paymentMethod !== 'cod') return res.status(404).json({ success: false, message: 'Pay-on-delivery order not found' });
  o.paymentStatus = 'paid';
  o.timeline.push({ event: 'cod_collected', description: `Cash/UPI collected on delivery${req.body?.note ? ` — ${String(req.body.note).slice(0, 120)}` : ''}`, actor: { role: 'admin', userId: req.user?._id, name: req.user?.name || '' }, timestamp: new Date() });
  await o.save();
  res.json({ success: true, order: o });
};
