// ============================================
// EPTOMART EXPRESS — Pricing / Margin Engine
// Implements spec sections 2 & 3:
//   1. Distribute total shipment/logistics cost across total procurement
//      weight to get a ₹/kg logistics cost, applied to every product
//      (including bunch-based products converted to their weight
//      equivalent).
//   2. Apply the default 20/20/20 margin stack (platform, salesman,
//      packing/retail-logistics) on top of procurement + logistics cost,
//      with per-product override support for low-cost produce.
// Pure functions — no DB calls — so they're easy to unit-test and reuse
// from the controller.
// ============================================

/**
 * Compute logistics cost per kg from a list of per-store shipment costs and
 * the total procurement weight (kg) across all stores for that shipment.
 * Example from spec: (1800 + 600 + 400) / 800 = 3.5 ₹/kg
 */
function computeLogisticsCostPerKg(storeCosts = [], totalProcurementKg = 0) {
  if (!totalProcurementKg || totalProcurementKg <= 0) return 0;
  const totalCost = storeCosts.reduce((sum, s) => sum + (Number(s.cost) || 0), 0);
  return round2(totalCost / totalProcurementKg);
}

/**
 * Convert a product's sale unit + quantity into a kg-equivalent, so the
 * per-kg logistics cost can be applied uniformly even to bunch/piece-based
 * produce (spec section 2's coriander example: 10 bunches = 1kg).
 */
function toKgEquivalent(product, quantity = 1) {
  if (product.unit === 'kg') return quantity;
  if (product.unit === 'gram') return quantity / 1000;
  // bunch / piece / litre / dozen — needs an explicit conversion ratio
  if (product.unitsPerKg && product.unitsPerKg > 0) {
    return quantity / product.unitsPerKg;
  }
  // No conversion ratio configured — logistics cost can't be meaningfully
  // distributed per-kg for this product; treat as 0 additional kg-cost
  // rather than guessing.
  return 0;
}

/**
 * Full selling-price breakdown for one unit of a product at a given store.
 * Returns each stage so the admin UI (and later, the customer-facing price
 * display) can show a transparent breakdown if needed.
 */
function computeSellingPrice(product, marginConfig, quantity = 1) {
  const procurementCost = Number(product.procurementBaseCost) || 0;
  const kgEquivalent = toKgEquivalent(product, quantity);
  const logisticsCostPerUnit = quantity > 0
    ? round2((marginConfig.logisticsCostPerKg || 0) * (kgEquivalent / quantity))
    : 0;

  const baseCostPerUnit = round2(procurementCost + logisticsCostPerUnit);

  // A product-specific custom margin REPLACES the entire default charge
  // stack (platform + salesman + packing) with just this one percentage —
  // it is not layered on top of or alongside the defaults. This is for
  // low-cost produce where the full 20/20/20 stack would price the item
  // out of the market (spec section 3). When no override is set, the
  // normal platform/salesman/packing stack applies as usual.
  const hasCustomMargin = product.customMarginPct != null;
  const platformPct = hasCustomMargin ? Number(product.customMarginPct) : Number(marginConfig.platformChargePct ?? 20);
  const salesmanPct = hasCustomMargin ? 0 : Number(marginConfig.salesmanChargePct ?? 20);
  const packingPct  = hasCustomMargin ? 0 : Number(marginConfig.packingChargePct ?? 20);

  const platformCharge = round2(baseCostPerUnit * (platformPct / 100));
  const salesmanCharge = round2(baseCostPerUnit * (salesmanPct / 100));
  const packingCharge  = round2(baseCostPerUnit * (packingPct / 100));

  // The customer-facing item price is always a whole rupee amount — no
  // paise — per admin preference. Only the final price is rounded this way;
  // the cost/charge breakdown above stays at 2dp so the admin's "Preview
  // Price" panel still shows an accurate accounting trail.
  const sellingPricePerUnit = roundRupee(baseCostPerUnit + platformCharge + salesmanCharge + packingCharge);

  return {
    procurementCost,
    logisticsCostPerUnit,
    baseCostPerUnit,
    platformPct, salesmanPct, packingPct,
    platformCharge, salesmanCharge, packingCharge,
    sellingPricePerUnit,
    totalForQuantity: roundRupee(sellingPricePerUnit * quantity),
  };
}

/** Haversine distance in km between two {lat, lng} points */
function distanceKm(a, b) {
  if (!a || !b) return Infinity;
  const R = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return round2(2 * R * Math.asin(Math.sqrt(h)));
}

function toRad(deg) { return (deg * Math.PI) / 180; }
function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
// Item/order prices are always whole rupees — no paise — per admin
// preference. Used for every customer- or admin-facing price figure;
// round2 is kept separate for non-price figures like distanceKm.
function roundRupee(n) { return Math.round(Number(n) || 0); }

/**
 * Minimum order value (₹) this store accepts from a customer at this distance — first row whose maxDistanceKm covers
 * the customer wins; beyond every row the farthest row's amount applies. No rows = 0 (no minimum).
 */
function minOrderForDistance(distanceKmValue, store) {
  const tiers = [...(store?.deliveryFeeConfig?.minOrderTiers || [])].sort((a, b) => a.maxDistanceKm - b.maxDistanceKm);
  if (!tiers.length || !Number.isFinite(distanceKmValue)) return 0;
  return Number((tiers.find(t => distanceKmValue <= t.maxDistanceKm) || tiers[tiers.length - 1]).minOrderValue) || 0;
}

/**
 * Delivery fee for an order, based purely on order value against this
 * store's own minimum-order threshold:
 *   - subtotal >= minOrderForFreeDelivery → free.
 *   - otherwise → the flat deliveryFeeBelowMinimum fee.
 * Deliberately irrespective of the customer's distance from the store — a
 * customer right next door ordering below the minimum is charged exactly
 * like one further away, so the minimum-order rule can't be sidestepped by
 * being nearby. Distance beyond maxDeliveryDistanceKm is handled
 * separately by the caller (that's a hard stop — "call us for a custom
 * order" — not a fee tier) and never affects this calculation.
 */
function computeDeliveryFee(subtotal, feeConfig) {
  const minOrder = Number(feeConfig?.minOrderForFreeDelivery ?? 0);
  if (subtotal >= minOrder) return 0;
  return roundRupee(feeConfig?.deliveryFeeBelowMinimum ?? 0);
}

/**
 * Distance-based delivery SURCHARGE — layered on top of computeDeliveryFee
 * above, not a replacement for it. The first feeConfig.freeDeliveryDistanceKm
 * of distance costs nothing extra; every full feeConfig.distanceStepKm
 * beyond that adds one more feeConfig.distanceChargePerStep. A step that's
 * only partially used still counts as a full step (Math.ceil) — e.g. with a
 * 5km free radius and a 2km step, a customer at 6km is 1km into the first
 * step, which still rounds up to one full ₹-per-step charge.
 * Returns 0 (no surcharge at all) when distanceChargePerStep isn't
 * configured (0 or missing) — this is the default for every store an admin
 * hasn't tuned, so delivery fees stay purely value-based until opted in.
 */
function computeDistanceSurcharge(distanceKmValue, feeConfig) {
  const chargePerStep = Number(feeConfig?.distanceChargePerStep ?? 0);
  if (!chargePerStep || !Number.isFinite(distanceKmValue)) return 0;
  const freeKm = Number(feeConfig?.freeDeliveryDistanceKm ?? 0);
  const stepKm = Number(feeConfig?.distanceStepKm ?? 0) || 1; // guard against a 0 step causing Infinity steps
  const extraKm = distanceKmValue - freeKm;
  if (extraKm <= 0) return 0;
  const steps = Math.ceil(extraKm / stepKm);
  return roundRupee(steps * chargePerStep);
}

/**
 * Estimated delivery time (minutes) for a given distance from the store,
 * using the admin-configured deliveryTimeTiers (see ExpressMarginConfig).
 * Tiers are evaluated in ascending maxDistanceKm order; the first tier the
 * distance fits within wins. A distance beyond every tier's maxDistanceKm
 * (shouldn't normally happen — that's what maxDeliveryDistanceKm is for)
 * falls back to the largest tier's etaMinutes rather than returning null.
 * Returns null only if no tiers are configured at all.
 */
function computeDeliveryEta(distanceKmValue, marginConfig, store) {
  // A store's own tiers (set by its owner/admin) win over the platform defaults
  const own = store?.deliveryFeeConfig?.deliveryTimeTiers;
  const tiers = Array.isArray(own) && own.length ? own : (Array.isArray(marginConfig?.deliveryTimeTiers) ? marginConfig.deliveryTimeTiers : []);
  if (!tiers.length) return null;
  const sorted = [...tiers].sort((a, b) => a.maxDistanceKm - b.maxDistanceKm);
  const match = sorted.find(t => distanceKmValue <= t.maxDistanceKm);
  return (match || sorted[sorted.length - 1]).etaMinutes;
}

/**
 * True when a same-day delivery window the customer picked has already started in IST (we're inside it
 * or past it), so it can no longer be promised. Quick Delivery / tomorrow / unknown labels → false.
 */
function slotAlreadyStarted(deliverySlot, store, now = new Date()) {
  if (!deliverySlot?.label || deliverySlot.isNextDay || deliverySlot.isQuick || /^quick/i.test(deliverySlot.label)) return false;
  const w = (store?.deliverySlots?.windows || []).find(x => x.label === deliverySlot.label);
  if (!w) return false;
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
    .formatToParts(now).map(x => [x.type, x.value]));
  if (deliverySlot.date && deliverySlot.date !== `${p.year}-${p.month}-${p.day}`) return false;   // not today's slot
  return Number(p.hour) + Number(p.minute) / 60 >= w.startHour;
}

module.exports = {
  slotAlreadyStarted,
  computeLogisticsCostPerKg,
  toKgEquivalent,
  computeSellingPrice,
  distanceKm,
  computeDeliveryFee,
  computeDistanceSurcharge,
  computeDeliveryEta,
  minOrderForDistance,
  roundRupee,
};
