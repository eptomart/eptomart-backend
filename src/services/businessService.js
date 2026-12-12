// Business-customer rules for Koyambedu checkout. Everything is a no-op unless the master switch is ON
// and the buyer's phone is on the admin's active business list — all other customers behave exactly as before.
const { BusinessConfig, BusinessCustomer } = require('../models/KoyambeduBusiness');

const normPhone = (p) => String(p || '').replace(/\D/g, '').slice(-10);

async function getConfig() {
  let c = await BusinessConfig.findOne({ key: 'default' }).lean();
  if (!c) c = { enabled: false, bannerTitle: 'Registered business? Get special offers', bannerText: 'Special prices and pay-on-delivery for hotels, caterers, retailers & institutions.', bannerStyle: 'hero' };
  return c;
}

/** The buyer's active business profile, or null (master off / not listed / inactive). */
async function resolveForUser(user) {
  try {
    if (!user) return null;
    const cfg = await getConfig();
    if (!cfg.enabled) return null;
    const ph = normPhone(user.phone);
    if (ph.length < 10) return null;
    return await BusinessCustomer.findOne({ phone: ph, isActive: true }).lean();
  } catch { return null; }
}

/** Special discount on the item subtotal (₹, 2dp), never more than what's left after any coupon. */
function computeDiscount(cust, subtotal, couponDiscount = 0) {
  if (!cust || !cust.discountValue || cust.discountType === 'none') return 0;
  if (subtotal < (cust.minOrderValue || 0)) return 0;
  let d = cust.discountType === 'percent' ? (subtotal * cust.discountValue) / 100 : cust.discountValue;
  if (cust.discountType === 'percent' && cust.maxDiscount > 0) d = Math.min(d, cust.maxDiscount);
  d = Math.min(d, Math.max(0, subtotal - (couponDiscount || 0)));
  return Math.round(d * 100) / 100;
}

/** Pay on delivery allowed for this profile and order total? */
function podAllowed(cust, total) {
  if (!cust?.payOnDelivery) return false;
  return !(cust.podMaxOrderValue > 0 && total > cust.podMaxOrderValue);
}

module.exports = { normPhone, getConfig, resolveForUser, computeDiscount, podAllowed };
