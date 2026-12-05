// ============================================
// KOYAMBEDU SETTINGS — Global singleton
// Stores market-wide settings like last price update time.
// Only one document exists (upserted via key='global').
// ============================================
const mongoose = require('mongoose');

const devAuditLogSchema = new mongoose.Schema({
  action:    { type: String, enum: ['enabled', 'disabled', 'expired'], required: true },
  by:        { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  byName:    { type: String },
  at:        { type: Date, default: Date.now },
  ip:        { type: String },
  expiresAt: { type: Date }, // only present on 'enabled' actions
}, { _id: false });

const koyambeduSettingsSchema = new mongoose.Schema({
  key: { type: String, default: 'global', unique: true },

  // Set every time any product price is updated (daily price / bulk update)
  lastProductUpdateTime: { type: Date },
  lastProductUpdateBy:   { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  lastProductUpdateByName: { type: String },

  // ── Development Payment Test Mode ──────────────────────────────────
  // Super Admin controlled — replaces ENABLE_TEST_PAYMENT_BUTTONS env var.
  paymentTestMode: {
    enabled:      { type: Boolean, default: false },
    enabledBy:    { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    enabledByName:{ type: String },
    enabledAt:    { type: Date },
    expiresAt:    { type: Date },   // null = no expiry (manual disable only)
    auditLog:     { type: [devAuditLogSchema], default: [] },
  },

  // ── Same-Day Delivery (Koyambedu Daily) ─────────────────────────────
  // Super Admin controlled global gate, checked in addition to (never in
  // place of) the existing per-date/per-slot KoyambeduDeliverySchedule
  // controls. `cutoffTime` replaces what was previously a hardcoded "9 AM"
  // in the checkout frontend. `enabled=false` fully turns off same-day
  // ordering platform-wide regardless of product flags or open slots.
  sameDayDelivery: {
    enabled:      { type: Boolean, default: true },
    cutoffTime:   { type: String, default: '09:00' }, // "HH:mm", 24-hour, IST
    updatedBy:    { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    updatedByName:{ type: String },
    updatedAt:    { type: Date },
  },

  // ── Low Weight Order Promo (Koyambedu Daily) ─────────────────────────
  // Super Admin controlled. Surfaces an EXISTING coupon (created/managed via
  // the universal Coupons admin page — discount type/value live there, not
  // here) as a suggested promo popup on the checkout payment step when the
  // cart's total gross weight is below thresholdKg. This setting only picks
  // WHICH coupon code to surface and AT WHAT weight threshold — it never
  // auto-applies anything; the customer must tap "Apply" themselves via the
  // existing coupon-apply flow, same as manually typing a code.
  lowWeightPromo: {
    enabled:      { type: Boolean, default: false },
    couponCode:   { type: String, default: null },
    thresholdKg:  { type: Number, default: 12 },
    updatedBy:    { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    updatedByName:{ type: String },
    updatedAt:    { type: Date },
  },

  // ── Fee waiver (Super Admin): 0–100 % off delivery charge / platform fee,
  // shown struck-out at checkout. Per-customer overrides live on User.
  feeDiscount: {
    deliveryPercent: { type: Number, default: 0, min: 0, max: 100 },
    platformPercent: { type: Number, default: 0, min: 0, max: 100 },
    updatedBy:       { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    updatedByName:   { type: String },
    updatedAt:       { type: Date },
  },

  // ── Customer-selectable offers + low-weight minimum (Super Admin) ──
  // lowWeightMinOrder: minimum cart value for light "small orders" (0 = use the
  // regular minimum). freeDelivery / freePlatform: shown to the customer as an
  // offer once the cart reaches minOrder; they opt in at checkout.
  offers: {
    lowWeightMinOrder: { type: Number, default: 0, min: 0 },
    freeDelivery: { enabled: { type: Boolean, default: false }, minOrder: { type: Number, default: 0, min: 0 }, percent: { type: Number, default: 100, min: 1, max: 100 }, maxKm: { type: Number, default: 0, min: 0 } },
    freePlatform: { enabled: { type: Boolean, default: false }, minOrder: { type: Number, default: 0, min: 0 }, percent: { type: Number, default: 100, min: 1, max: 100 }, maxKm: { type: Number, default: 0, min: 0 } },
    updatedByName: String,
    updatedAt: Date,
  },

  // ── Minimum Order Value — NORMAL products (Koyambedu Daily) ─────────
  // Super Admin controlled. Replaces the old hardcoded ₹799 floor in
  // placeOrder. Kept separate from KoyambeduComboSettings.minOrderValue,
  // which governs carts containing a combo item instead — see that model
  // for the combo-side equivalent of both fields below.
  orderMinimum: {
    value: { type: Number, default: 799 },
    // Reward for reaching the minimum above: since the minimum is already
    // enforced before an order can be placed, every successful normal order
    // has "achieved" it — this just controls whether/how much platform fee
    // is then discounted for that order.
    platformFeeDiscount: {
      enabled: { type: Boolean, default: false },
      type:    { type: String, enum: ['flat', 'percent'], default: 'flat' }, // flat = ₹ off, percent = % off
      value:   { type: Number, default: 0 },
    },
    updatedBy:     { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    updatedByName: { type: String },
    updatedAt:     { type: Date },
  },

  // ── Booking window & global slot switches (Koyambedu Daily schedule) ──
  // advanceDays = how many days customers can book, counting today
  // (2 = today + tomorrow, 7 = a week ahead). disabledSlots = slot keys
  // switched OFF for every day; a single day can still override a slot ON
  // (see KoyambeduDeliverySchedule slot.override). A date beyond the window
  // is bookable only if the admin opened it for pre-booking (schedule.advanceOpen).
  scheduleConfig: {
    advanceDays:   { type: Number, default: 2, min: 1, max: 90 },
    disabledSlots: { type: [String], default: [] },
    updatedByName: { type: String },
    updatedAt:     { type: Date },
  },

  // ── Delivery Hubs ──────────────────────────────────────────────────
  // Super Admin controlled. Delivery distance (and therefore delivery charge)
  // is measured from the NEAREST ACTIVE hub instead of always from the
  // Koyambedu market. A hub is either mapped from an Eptomart Express store
  // (expressStore set — coordinates copied from that store) or a custom pin.
  // With no active hubs, distance falls back to the Koyambedu market so
  // behaviour is unchanged until the admin adds a hub.
  // Farthest distance (km) from the nearest hub we deliver to. 0 = no limit.
  maxDeliveryKm: { type: Number, default: 0, min: 0 },

  hubs: {
    type: [{
      name:         { type: String, required: true, trim: true },
      lat:          { type: Number, required: true },
      lng:          { type: Number, required: true },
      expressStore: { type: mongoose.Schema.Types.ObjectId, ref: 'ExpressStore', default: null },
      isActive:     { type: Boolean, default: true },
      // Hub-wise offer radius (km). null/blank = use the default "Within km" of the offer.
      freeDeliveryKm: { type: Number, default: null, min: 0 },
      freePlatformKm: { type: Number, default: null, min: 0 },
      // Hub-wise delivery charge by distance, e.g. [{upToKm:5,charge:0},{upToKm:10,charge:60},{upToKm:20,charge:120}].
      // First tier whose upToKm >= distance applies. Empty = the standard slabs (unchanged). Beyond the last tier → standard slabs.
      deliveryTiers: { type: [{ _id: false, upToKm: { type: Number, required: true, min: 0 }, charge: { type: Number, required: true, min: 0 } }], default: [] },
    }],
    default: [],
  },

}, { timestamps: true });

/** Upsert the global lastProductUpdateTime */
koyambeduSettingsSchema.statics.touchPriceUpdate = async function(userId, userName) {
  return this.findOneAndUpdate(
    { key: 'global' },
    { lastProductUpdateTime: new Date(), lastProductUpdateBy: userId, lastProductUpdateByName: userName },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
};

/** Booking window + globally-off slots, with safe defaults. */
koyambeduSettingsSchema.statics.getScheduleConfig = async function() {
  const doc = await this.findOne({ key: 'global' }).select('scheduleConfig').lean();
  const c = doc?.scheduleConfig || {};
  const n = Number(c.advanceDays);
  return {
    advanceDays: Number.isFinite(n) && n >= 1 ? Math.min(90, Math.floor(n)) : 2,
    disabledSlots: Array.isArray(c.disabledSlots) ? c.disabledSlots : [],
  };
};

const _KB_LAT = 13.0748, _KB_LNG = 80.2136;
const _hav = (lat1, lon1, lat2, lon2) => {
  const R = 6371, r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};
/** Distance from (lat,lng) to the nearest active hub → { distanceKm, hubName }. Falls back to Koyambedu market. */
koyambeduSettingsSchema.statics.distanceFromNearestHub = async function(lat, lng) {
  const doc = await this.findOne({ key: 'global' }).select('hubs').lean();
  const hubs = (doc?.hubs || []).filter(h => h.isActive !== false && Number.isFinite(h.lat) && Number.isFinite(h.lng));
  if (!hubs.length) return { distanceKm: _hav(lat, lng, _KB_LAT, _KB_LNG), hubName: 'Koyambedu', hub: {} };
  let best = null;
  for (const h of hubs) {
    const d = _hav(lat, lng, h.lat, h.lng);
    if (!best || d < best.distanceKm) best = { distanceKm: d, hubName: h.name, hub: { freeDeliveryKm: h.freeDeliveryKm ?? null, freePlatformKm: h.freePlatformKm ?? null, deliveryTiers: h.deliveryTiers || [] } };
  }
  return best;
};

/** Delivery tiers of a hub by name (used when an order is re-priced later). */
koyambeduSettingsSchema.statics.tiersForHub = async function(hubName) {
  if (!hubName) return [];
  const doc = await this.findOne({ key: 'global' }).select('hubs').lean();
  return (doc?.hubs || []).find(h => h.name === hubName)?.deliveryTiers || [];
};
/** Charge for a distance from a hub's tiers → number, or null when no tier applies. */
koyambeduSettingsSchema.statics.tierCharge = function(tiers, distanceKm) {
  const sorted = [...(tiers || [])].sort((a, b) => a.upToKm - b.upToKm);
  const t = sorted.find(x => distanceKm <= x.upToKm);
  return t ? Number(t.charge) : null;
};

/** Get the global settings doc (creates if missing) */
koyambeduSettingsSchema.statics.getGlobal = async function() {
  let doc = await this.findOne({ key: 'global' });
  if (!doc) doc = await this.create({ key: 'global' });
  return doc;
};

/**
 * Check if payment test mode is currently active.
 * Automatically expires the mode if expiresAt has passed.
 * Returns { enabled, expiresAt, justExpired }
 */
koyambeduSettingsSchema.statics.checkPaymentTestMode = async function() {
  const doc = await this.findOne({ key: 'global' });
  if (!doc || !doc.paymentTestMode?.enabled) return { enabled: false };

  const ptm = doc.paymentTestMode;

  // Check expiry
  if (ptm.expiresAt && new Date() > ptm.expiresAt) {
    // Auto-expire
    await this.findOneAndUpdate(
      { key: 'global' },
      {
        'paymentTestMode.enabled':   false,
        'paymentTestMode.expiresAt': null,
        $push: {
          'paymentTestMode.auditLog': {
            action: 'expired', by: ptm.enabledBy, byName: ptm.enabledByName, at: new Date(),
          },
        },
      }
    );
    return { enabled: false, justExpired: true };
  }

  return { enabled: true, expiresAt: ptm.expiresAt };
};

/** Get the current same-day delivery gate ({ enabled, cutoffTime }), with safe defaults if unset. */
koyambeduSettingsSchema.statics.getSameDayDelivery = async function() {
  const doc = await this.findOne({ key: 'global' }).select('sameDayDelivery').lean();
  const sd = doc?.sameDayDelivery || {};
  return {
    enabled: sd.enabled !== undefined ? sd.enabled : true,
    cutoffTime: sd.cutoffTime || '09:00',
  };
};

/** Get the current low-weight promo gate ({ enabled, couponCode, thresholdKg }), with safe defaults if unset. */
koyambeduSettingsSchema.statics.getLowWeightPromo = async function() {
  const doc = await this.findOne({ key: 'global' }).select('lowWeightPromo').lean();
  const lw = doc?.lowWeightPromo || {};
  return {
    enabled:     lw.enabled || false,
    couponCode:  lw.couponCode || null,
    thresholdKg: lw.thresholdKg || 12,
  };
};

/** Get the current normal-products minimum order config, with safe defaults if unset. */
koyambeduSettingsSchema.statics.getOrderMinimum = async function() {
  const doc = await this.findOne({ key: 'global' }).select('orderMinimum').lean();
  const om = doc?.orderMinimum || {};
  return {
    value: om.value ?? 799,
    platformFeeDiscount: {
      enabled: om.platformFeeDiscount?.enabled || false,
      type:    om.platformFeeDiscount?.type    || 'flat',
      value:   om.platformFeeDiscount?.value   ?? 0,
    },
  };
};

/** Offers config with safe defaults. */
koyambeduSettingsSchema.statics.getOffers = async function() {
  const doc = await this.findOne({ key: 'global' }).select('offers').lean();
  const o = doc?.offers || {};
  const blk = (b) => ({ enabled: !!b?.enabled, minOrder: b?.minOrder || 0, percent: b?.percent || 100, maxKm: b?.maxKm || 0 });
  return { lowWeightMinOrder: o.lowWeightMinOrder || 0, freeDelivery: blk(o.freeDelivery), freePlatform: blk(o.freePlatform), updatedByName: o.updatedByName || null, updatedAt: o.updatedAt || null };
};

/** Global fee waiver percentages (0 when unset). */
koyambeduSettingsSchema.statics.getFeeDiscount = async function() {
  const doc = await this.findOne({ key: 'global' }).select('feeDiscount').lean();
  const f = doc?.feeDiscount || {};
  return { deliveryPercent: f.deliveryPercent || 0, platformPercent: f.platformPercent || 0, updatedByName: f.updatedByName || null, updatedAt: f.updatedAt || null };
};

module.exports = mongoose.model('KoyambeduSettings', koyambeduSettingsSchema);
