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
  effect: t.effect || 'none', effectIntensity: t.effectIntensity || 'low', giftCount: (t.gifts || []).filter(g => g.code).length, mascot: t.mascot || 'none', mascotImage: t.mascotImage || '', mascotMessage: t.mascotMessage || '', updatedAt: t.updatedAt,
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
      out.gifts.push({ amount, minOrder, code: String(g?.code || ''), couponId: g?.couponId || null });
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

// ── Santa's gift coupons ─────────────────────────────────────────────────────
const EptoFreshCoupon = require('../models/EptoFreshCoupon');
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const randomCode = () => 'SANTA-' + Array.from({ length: 5 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
const giftLabel = (g) => `Flat ₹${g.amount} off on your next order${g.minOrder ? ` (orders above ₹${g.minOrder})` : ''}`;

// Make sure every gift of this theme has a live coupon with a random code; keep existing codes when the offer is unchanged.
async function ensureGiftCodes(theme) {
  const now = new Date();
  const validFrom = theme.startAt && theme.startAt < now ? theme.startAt : now;
  const validTo = theme.endAt && theme.endAt > now ? theme.endAt : new Date(now.getTime() + 30 * 86400000);
  for (const g of theme.gifts || []) {
    let cp = g.couponId ? await EptoFreshCoupon.findById(g.couponId) : null;
    if (cp && (cp.discountValue !== g.amount || (cp.minOrderValue || 0) !== (g.minOrder || 0))) { cp.isActive = false; await cp.save(); cp = null; g.code = ''; }   // offer changed → new code
    if (!cp) {
      for (let tries = 0; tries < 6 && !cp; tries++) {
        try {
          cp = await EptoFreshCoupon.create({ code: randomCode(), description: giftLabel(g), discountType: 'flat', discountValue: g.amount, minOrderValue: g.minOrder || 0,
            maxUsage: theme.giftMaxUses || 300, maxPerUser: 1, validFrom, validTo, isActive: true, platformRestriction: 'all', requestStatus: 'admin_created' });
        } catch (e) { if (e.code !== 11000) throw e; }
      }
      if (!cp) continue;
      g.code = cp.code; g.couponId = cp._id;
    } else { cp.isActive = true; cp.validFrom = validFrom; cp.validTo = validTo; cp.maxUsage = theme.giftMaxUses || cp.maxUsage; await cp.save(); }
  }
  theme.markModified('gifts'); await theme.save();
  return theme;
}
async function setGiftCouponsActive(theme, on) {
  const ids = (theme?.gifts || []).map(g => g.couponId).filter(Boolean);
  if (ids.length) await EptoFreshCoupon.updateMany({ _id: { $in: ids } }, { $set: { isActive: on } });
}

// POST /api/theme/santa-gift (public) — Santa hands the visitor one of the live theme's gifts at random
const _giftHits = new Map();
exports.santaGift = async (req, res) => {
  try {
    const ip = req.ip || 'x'; const now = Date.now();
    const hits = (_giftHits.get(ip) || []).filter(t => now - t < 3600_000);
    if (hits.length >= 30) return res.status(429).json({ success: false, message: 'Santa needs a little rest — try again later' });
    hits.push(now); _giftHits.set(ip, hits);
    const live = await resolveLive();
    const gifts = (live?.gifts || []).filter(g => g.code && g.couponId);
    if (!gifts.length) return res.json({ success: true, gift: null });
    const cps = await EptoFreshCoupon.find({ _id: { $in: gifts.map(g => g.couponId) }, isActive: true, validTo: { $gte: new Date() } }).lean();
    const usable = gifts.filter(g => { const cp = cps.find(c => String(c._id) === String(g.couponId)); return cp && (cp.usedCount || 0) < (cp.maxUsage || 1e9); });
    if (!usable.length) return res.json({ success: true, gift: null });
    const g = usable[Math.floor(Math.random() * usable.length)];
    const cp = cps.find(c => String(c._id) === String(g.couponId));
    res.json({ success: true, gift: { code: g.code, label: giftLabel(g), amount: g.amount, minOrder: g.minOrder || 0, validTo: cp.validTo } });
  } catch (e) { console.error('[theme.santaGift]', e.message); res.json({ success: true, gift: null }); }
};

exports.create = async (req, res) => {
  try {
    const { out, error } = clean(req.body || {});
    if (error) return bad(res, error);
    let t = await AppTheme.create({ ...out, createdBy: req.user?.name || 'Admin' });
    if (t.gifts?.length) t = await ensureGiftCodes(t);
    clear('theme:active');
    res.status(201).json({ success: true, theme: t });
  } catch (e) { console.error('[theme.create]', e.message); res.status(500).json({ success: false, message: 'Failed to create theme' }); }
};

exports.update = async (req, res) => {
  try {
    const { out, error } = clean(req.body || {}, true);
    if (error) return bad(res, error);
    if (out.gifts) {   // keep the generated code/coupon of unchanged offers (matched by position)
      const prev = await AppTheme.findById(req.params.id).select('gifts').lean();
      out.gifts = out.gifts.map((g, i) => { const o = prev?.gifts?.[i]; return o && o.amount === g.amount && (o.minOrder || 0) === g.minOrder ? { ...g, code: o.code, couponId: o.couponId } : { ...g, code: '', couponId: null }; });
    }
    let t = await AppTheme.findByIdAndUpdate(req.params.id, { $set: out }, { new: true });
    if (!t) return res.status(404).json({ success: false, message: 'Theme not found' });
    if (t.gifts?.length) t = await ensureGiftCodes(t);
    clear('theme:active');
    res.json({ success: true, theme: t });
  } catch (e) { console.error('[theme.update]', e.message); res.status(500).json({ success: false, message: 'Failed to update theme' }); }
};

exports.remove = async (req, res) => {
  try {
    const t = await AppTheme.findByIdAndDelete(req.params.id);
    if (!t) return res.status(404).json({ success: false, message: 'Theme not found' });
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
    if (t.gifts?.length) await ensureGiftCodes(t);   // generate / refresh Santa's gift codes when the theme goes live
    clear('theme:active');
    res.json({ success: true, theme: t });
  } catch (e) { console.error('[theme.activate]', e.message); res.status(500).json({ success: false, message: 'Failed to activate theme' }); }
};

// POST /deactivate — back to the normal Eptomart look (scheduled themes can still apply by date)
exports.deactivate = async (req, res) => {
  try {
    for (const t of await AppTheme.find({ isActive: true })) await setGiftCouponsActive(t, false);   // gift codes stop working when the theme is switched off
    await AppTheme.updateMany({ isActive: true }, { $set: { isActive: false } });
    clear('theme:active');
    res.json({ success: true });
  } catch (e) { res.status(500).json({ success: false, message: 'Failed to switch off theme' }); }
};

exports._resolveLive = resolveLive;
