// Festival themes — super admin manages them; everyone reads the one that is currently live.
const AppTheme = require('../models/AppTheme');
const { memo, clear } = require('../utils/ttlCache');

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const EFFECTS = ['none', 'snow', 'confetti', 'sparkle', 'lanterns', 'hearts', 'flowers'];
const bad = (res, m) => res.status(400).json({ success: false, message: m });

const publicShape = (t) => t && ({
  _id: t._id, name: t.name, emoji: t.emoji, primary: t.primary, accent: t.accent, dark: t.dark, pageBg: t.pageBg || '', secondary: t.secondary || '',
  badge: t.badge || '', logoEmoji: t.logoEmoji || '', ornament: t.ornament || '', lights: !!t.lights, iconTint: !!t.iconTint,
  banner: { enabled: !!t.banner?.enabled && !!t.banner?.text, text: t.banner?.text || '', link: t.banner?.link || '' },
  effect: t.effect || 'none', effectIntensity: t.effectIntensity || 'low', giftCount: (t.gifts || []).length, mascot: t.mascot || 'none', mascotImage: t.mascotImage || '', mascotMessage: t.mascotMessage || '', updatedAt: t.updatedAt,
});

// Manually selected theme wins; otherwise a scheduled theme whose window contains "now" (latest start wins).
async function resolveLive(now = new Date()) {
  const manual = await AppTheme.findOne({ isActive: true }).lean();
  if (manual) return manual;
  const scheduled = await AppTheme.find({ autoApply: true, startAt: { $lte: now }, endAt: { $gte: now } }).sort({ startAt: -1 }).limit(1).lean();
  return scheduled[0] || null;
}

// GET /api/theme/active  (public, cached 60s)
exports.getActive = async (req, res) => {
  try {
    const theme = await memo('theme:active', 60_000, async () => publicShape(await resolveLive()));
    res.set?.('Cache-Control', 'public, max-age=60');
    res.json({ success: true, theme: theme || null });
  } catch (e) { console.error('[theme.getActive]', e.message); res.json({ success: true, theme: null }); }
};

// ── admin ──
exports.list = async (req, res) => {
  try {
    const themes = await AppTheme.find({}).sort({ createdAt: -1 }).lean();
    const live = await resolveLive();
    res.json({ success: true, themes, liveId: live?._id || null });
  } catch (e) { console.error('[theme.list]', e.message); res.status(500).json({ success: false, message: 'Failed to load themes' }); }
};

function clean(b, partial = false) {
  const out = {};
  const str = (k, max) => { if (b[k] !== undefined) out[k] = String(b[k] ?? '').trim().slice(0, max); };
  str('name', 60); str('emoji', 8); str('badge', 30); str('logoEmoji', 8); str('ornament', 8);
  if (b.lights !== undefined) out.lights = !!b.lights;
  if (b.iconTint !== undefined) out.iconTint = !!b.iconTint;
  if (b.secondary !== undefined) { if (b.secondary && !HEX.test(String(b.secondary))) return { error: 'Green replacement must be a colour like #2e7d32' }; out.secondary = b.secondary ? String(b.secondary) : ''; }
  for (const k of ['primary', 'accent', 'dark']) if (b[k] !== undefined) { if (!HEX.test(String(b[k]))) return { error: `${k} must be a colour like #d32f2f` }; out[k] = String(b[k]); }
  if (b.pageBg !== undefined) { if (b.pageBg && !HEX.test(String(b.pageBg))) return { error: 'Page tint must be a colour like #fff5f5' }; out.pageBg = b.pageBg ? String(b.pageBg) : ''; }
  if (b.banner !== undefined) out.banner = { enabled: b.banner?.enabled !== false, text: String(b.banner?.text || '').trim().slice(0, 140), link: String(b.banner?.link || '').trim().slice(0, 300) };
  if (b.effect !== undefined) { if (!EFFECTS.includes(b.effect)) return { error: 'Unknown effect' }; out.effect = b.effect; }
  if (b.effectIntensity !== undefined) out.effectIntensity = b.effectIntensity === 'medium' ? 'medium' : 'low';
  if (b.mascot !== undefined) out.mascot = ['none', 'santa'].includes(b.mascot) ? b.mascot : 'none';
  if (b.mascotImage !== undefined) { const u = String(b.mascotImage || '').trim(); if (u && !/^(https:\/\/|\/)/.test(u)) return { error: 'Mascot image must be an https:// link' }; out.mascotImage = u.slice(0, 400); }
  if (b.gifts !== undefined) {
    const arr = Array.isArray(b.gifts) ? b.gifts : [];
    if (arr.length > 5) return { error: 'Santa can give at most 5 gifts' };
    out.gifts = [];
    for (const g of arr) {
      const amount = Math.round(Number(g?.amount)), minOrder = Math.round(Number(g?.minOrder) || 0);
      if (!Number.isFinite(amount) || amount < 1 || amount > 5000) return { error: 'Each gift needs a flat amount between ₹1 and ₹5000' };
      if (minOrder < 0 || minOrder > 100000) return { error: 'Minimum order must be between ₹0 and ₹1,00,000' };
      out.gifts.push({ amount, minOrder });
    }
  }
  if (b.giftMaxUses !== undefined) out.giftMaxUses = Math.min(100000, Math.max(1, Math.round(Number(b.giftMaxUses)) || 300));
  if (b.mascotMessage !== undefined) out.mascotMessage = String(b.mascotMessage || '').trim().slice(0, 240);
  if (b.autoApply !== undefined) out.autoApply = !!b.autoApply;
  for (const k of ['startAt', 'endAt']) if (b[k] !== undefined) { out[k] = b[k] ? new Date(b[k]) : null; if (out[k] && isNaN(out[k])) return { error: `${k} is not a valid date` }; }
  if (!partial && !out.name) return { error: 'Give the theme a name' };
  if (out.autoApply && (!(out.startAt) || !(out.endAt))) return { error: 'Pick a start and end date for automatic switching' };
  if (out.startAt && out.endAt && out.endAt < out.startAt) return { error: 'End date is before the start date' };
  return { out };
}

// ── Santa's gifts: a fresh, single-use coupon is minted per visitor on tap ───────────────
const EptoFreshCoupon = require('../models/EptoFreshCoupon');
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const randomCode = () => 'SANTA-' + Array.from({ length: 6 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
const giftLabel = (g) => `Flat ₹${g.amount} off on your next order${g.minOrder ? ` (orders above ₹${g.minOrder})` : ''}`;
const GIFT_TTL_MS = 3 * 3600_000;   // a gift lasts one shopping session (3 hours)
const shape = (cp, g) => ({ code: cp.code, label: giftLabel(g || { amount: cp.discountValue, minOrder: cp.minOrderValue }), amount: cp.discountValue, minOrder: cp.minOrderValue || 0, validTo: cp.validTo, personal: !!cp.assignedUser });

// Switching the theme off kills every unused Santa gift
async function endSantaGifts() { await EptoFreshCoupon.updateMany({ source: /^santa:/, isActive: true }, { $set: { isActive: false } }); }

// POST /api/theme/santa-gift (public, optional login)
//  • logged in  → a personal coupon only that account can redeem; one per user per theme (tapping again returns the same one)
//  • logged out → a single-use code valid for 3 hours (it can only be redeemed after logging in at checkout)
const _giftHits = new Map(); const _anonHits = new Map();
const _recent = (m, k, win) => { const now = Date.now(); const h = (m.get(k) || []).filter(t => now - t < win); m.set(k, h); return h; };
exports.santaGift = async (req, res) => {
  try {
    const ip = req.ip || 'x'; const hits = _recent(_giftHits, ip, 3600_000);
    if (hits.length >= 30) return res.status(429).json({ success: false, message: 'Santa needs a little rest — try again later' });
    hits.push(Date.now());
    const live = await resolveLive();
    const offers = (live?.gifts || []).filter(g => g.amount > 0);
    if (!offers.length) return res.json({ success: true, gift: null });
    const tag = `santa:${live._id}`; const now = new Date(); const uid = req.user?._id || null;

    if (uid) {   // same user, same theme → the gift they already have (or none if they've used it)
      const mine = await EptoFreshCoupon.findOne({ source: tag, assignedUser: uid }).sort({ createdAt: -1 }).lean();
      if (mine) {
        if (mine.isActive && mine.validTo >= now && (mine.usedCount || 0) < (mine.maxUsage || 1)) return res.json({ success: true, gift: shape(mine) });
        if (mine.usedCount > 0) return res.json({ success: true, gift: null, already: 'used' });
        if (!req.body?.renew) return res.json({ success: true, gift: null, already: 'expired' });   // Santa asks first; the app re-calls with renew:true
      }
    } else {
      const anon = _recent(_anonHits, ip, 3600_000);
      if (anon.length >= 3) return res.json({ success: true, gift: null });
      anon.push(Date.now());
    }
    const g = offers[Math.floor(Math.random() * offers.length)];
    const validTo = new Date(Math.min(now.getTime() + GIFT_TTL_MS, live.endAt && new Date(live.endAt) > now ? new Date(live.endAt).getTime() : Infinity));
    let cp = null;
    for (let tries = 0; tries < 6 && !cp; tries++) {
      try {
        cp = await EptoFreshCoupon.create({ code: randomCode(), description: giftLabel(g), discountType: 'flat', discountValue: g.amount, minOrderValue: g.minOrder || 0,
          maxUsage: 1, maxPerUser: 1, validFrom: now, validTo, isActive: true, platformRestriction: 'all', requestStatus: 'admin_created', source: tag, assignedUser: uid });
      } catch (e) { if (e.code !== 11000) throw e; }
    }
    res.json({ success: true, gift: cp ? shape(cp, g) : null });
  } catch (e) { console.error('[theme.santaGift]', e.message); res.json({ success: true, gift: null }); }
};

exports.create = async (req, res) => {
  try {
    const { out, error } = clean(req.body || {});
    if (error) return bad(res, error);
    let t = await AppTheme.create({ ...out, createdBy: req.user?.name || 'Admin' });
    clear('theme:active');
    res.status(201).json({ success: true, theme: t });
  } catch (e) { console.error('[theme.create]', e.message); res.status(500).json({ success: false, message: 'Failed to create theme' }); }
};

exports.update = async (req, res) => {
  try {
    const { out, error } = clean(req.body || {}, true);
    if (error) return bad(res, error);
    let t = await AppTheme.findByIdAndUpdate(req.params.id, { $set: out }, { new: true });
    if (!t) return res.status(404).json({ success: false, message: 'Theme not found' });
    clear('theme:active');
    res.json({ success: true, theme: t });
  } catch (e) { console.error('[theme.update]', e.message); res.status(500).json({ success: false, message: 'Failed to update theme' }); }
};

exports.remove = async (req, res) => {
  try {
    const t = await AppTheme.findByIdAndDelete(req.params.id);
    if (!t) return res.status(404).json({ success: false, message: 'Theme not found' });
    await EptoFreshCoupon.updateMany({ source: `santa:${t._id}`, isActive: true }, { $set: { isActive: false } });
    clear('theme:active');
    res.json({ success: true });
  } catch (e) { res.status(500).json({ success: false, message: 'Failed to delete theme' }); }
};

// POST /:id/activate — only one theme is manually live at a time
exports.activate = async (req, res) => {
  try {
    const t = await AppTheme.findById(req.params.id);
    if (!t) return res.status(404).json({ success: false, message: 'Theme not found' });
    await AppTheme.updateMany({ _id: { $ne: t._id }, isActive: true }, { $set: { isActive: false } });
    t.isActive = true; await t.save();
    clear('theme:active');
    res.json({ success: true, theme: t });
  } catch (e) { console.error('[theme.activate]', e.message); res.status(500).json({ success: false, message: 'Failed to activate theme' }); }
};

// POST /deactivate — back to the normal Eptomart look (scheduled themes can still apply by date)
exports.deactivate = async (req, res) => {
  try {
    await endSantaGifts();   // unused Santa gifts stop working when the theme is switched off
    await AppTheme.updateMany({ isActive: true }, { $set: { isActive: false } });
    clear('theme:active');
    res.json({ success: true });
  } catch (e) { res.status(500).json({ success: false, message: 'Failed to switch off theme' }); }
};

exports._resolveLive = resolveLive;
