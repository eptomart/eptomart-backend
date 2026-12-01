// Public "Today's Koyambedu rate" list for the SEO page /koyambedu-rates.
// Read-only, no login. Prices are the same selling prices shown in the shop (lowest per-unit price
// of each product / grade). Cached 5 min with stale-while-revalidate, so Google and visitors are instant.
const KoyambeduProduct = require('../models/KoyambeduProduct');
const { getLowestUnitPrice, getLowestUnitPriceAcrossGrades } = require('../utils/variantPricingService');
const { swr } = require('../utils/ttlCache');

const GRADE_LABEL = { premium: 'Premium', mixed: 'Mixed', economy: 'Economy' };

async function buildRates() {
  const prods = await KoyambeduProduct.find({
    isActive: true, isAvailable: true, isCombo: { $ne: true },
    $or: [{ approvalStatus: 'approved' }, { approvalStatus: { $exists: false } }],
  }).select('name nameTamil unit category gradesEnabled grades variants updatedAt')
    .populate('category', 'name').sort({ name: 1 }).lean();

  let updatedAt = 0;
  const items = [];
  for (const p of prods) {
    updatedAt = Math.max(updatedAt, new Date(p.updatedAt || 0).getTime());
    let from = 0; let grades = [];
    if (p.gradesEnabled && p.grades?.length) {
      from = getLowestUnitPriceAcrossGrades(p.grades);
      grades = p.grades.filter(g => g.isActive).map(g => ({ name: g.gradeName || GRADE_LABEL[g.gradeKey] || g.gradeKey, price: getLowestUnitPrice(g.variants || []) })).filter(g => g.price > 0);
    } else from = getLowestUnitPrice(p.variants || []) || Number(p.finalPrice) || 0;
    if (!(from > 0)) continue;
    items.push({ id: p._id, name: p.name, nameTamil: p.nameTamil || '', category: p.category?.name || 'Other', unit: p.unit || 'kg', price: Math.round(from * 100) / 100, grades });
  }
  return { updatedAt: updatedAt ? new Date(updatedAt).toISOString() : new Date().toISOString(), count: items.length, items };
}

exports.publicRates = async (req, res) => {
  try {
    const data = await swr('koyambedu:rates', 5 * 60 * 1000, 60 * 60 * 1000, buildRates);
    res.set?.('Cache-Control', 'public, max-age=120, s-maxage=300');
    res.json({ success: true, ...data });
  } catch (e) {
    console.error('[koyambedu.publicRates]', e.message);
    res.status(500).json({ success: false, message: 'Could not load rates' });
  }
};

// GET /koyambedu/public/welcome-offer — the coupon advertised in the Home page banner (null if none)
exports.welcomeOffer = async (req, res) => {
  try {
    const EptoFreshCoupon = require('../models/EptoFreshCoupon');
    const now = new Date();
    const c = await EptoFreshCoupon.findOne({ isWelcomeOffer: true, isActive: true, validFrom: { $lte: now }, validTo: { $gte: now }, requestStatus: { $in: ['admin_created', 'approved'] } })
      .select('code description discountType discountValue maxDiscount minOrderValue maxUsage usedCount validTo').lean();
    if (!c || c.usedCount >= c.maxUsage) return res.json({ success: true, offer: null });
    res.set?.('Cache-Control', 'public, max-age=60');
    res.json({ success: true, offer: { code: c.code, description: c.description || '', type: c.discountType, value: c.discountValue, maxDiscount: c.maxDiscount || null, minOrder: c.minOrderValue || 0, validTo: c.validTo } });
  } catch (e) { res.json({ success: true, offer: null }); }
};
