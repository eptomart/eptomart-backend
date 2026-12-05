// ============================================
// KOYAMBEDU DELIVERY HUBS — Super Admin
// Hubs are the origins delivery distance is measured from (nearest active
// one wins). A hub can be mapped from an Express store or a custom pin.
// ============================================
const KoyambeduSettings = require('../models/KoyambeduSettings');
const ExpressStore = require('../models/ExpressStore');

// GET /admin/hubs → { hubs, expressStores }
exports.list = async (req, res) => {
  try {
    const doc = await KoyambeduSettings.getGlobal();
    const stores = await ExpressStore.find({ isArchived: false }).select('name city address location isActive').sort({ name: 1 }).lean();
    res.json({
      success: true, maxDeliveryKm: doc.maxDeliveryKm || 0,
      hubs: (doc.hubs || []).map(h => ({ _id: h._id, name: h.name, lat: h.lat, lng: h.lng, expressStore: h.expressStore || null, isActive: h.isActive !== false, freeDeliveryKm: h.freeDeliveryKm ?? null, freePlatformKm: h.freePlatformKm ?? null, deliveryTiers: h.deliveryTiers || [] })),
      expressStores: stores.map(s => ({ _id: s._id, name: s.name, city: s.city, address: s.address, lat: s.location?.lat, lng: s.location?.lng, isActive: s.isActive })),
    });
  } catch (e) { console.error('[hubs.list]', e); res.status(500).json({ success: false, message: 'Failed to load hubs' }); }
};

// PUT /admin/hubs { hubs: [{name, lat, lng, expressStore?, isActive}] } — replaces the list
exports.save = async (req, res) => {
  try {
    const raw = Array.isArray(req.body.hubs) ? req.body.hubs : [];
    const storeIds = raw.map(h => h.expressStore).filter(Boolean);
    const stores = storeIds.length ? await ExpressStore.find({ _id: { $in: storeIds } }).select('name location').lean() : [];
    const byId = new Map(stores.map(s => [String(s._id), s]));
    const hubs = [];
    for (const h of raw) {
      const st = h.expressStore ? byId.get(String(h.expressStore)) : null;
      // Express-mapped hubs always take the store's current coordinates
      const lat = st ? st.location?.lat : Number(h.lat);
      const lng = st ? st.location?.lng : Number(h.lng);
      const name = String(h.name || st?.name || '').trim();
      if (!name) return res.status(400).json({ success: false, message: 'Every hub needs a name' });
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
        return res.status(400).json({ success: false, message: `"${name}" needs a valid latitude and longitude` });
      }
      const km = (v) => (v === '' || v == null) ? null : Number(v);
      const fd = km(h.freeDeliveryKm), fp = km(h.freePlatformKm);
      for (const [lbl, v] of [['Free delivery km', fd], ['Free platform fee km', fp]]) {
        if (v !== null && !(v >= 0 && v <= 500)) return res.status(400).json({ success: false, message: `"${name}": ${lbl} must be 0–500` });
      }
      // Delivery tiers: [{ upToKm, charge }] — strictly increasing distances, charge ≥ 0 (0 = free)
      const tiers = [];
      for (const t of (Array.isArray(h.deliveryTiers) ? h.deliveryTiers : [])) {
        if (t.upToKm === '' || t.upToKm == null) continue;
        const upToKm = Number(t.upToKm), charge = Number(t.charge === '' || t.charge == null ? 0 : t.charge);
        if (!(upToKm > 0 && upToKm <= 500)) return res.status(400).json({ success: false, message: `"${name}": each tier needs a distance between 0 and 500 km` });
        if (!(charge >= 0 && charge <= 100000)) return res.status(400).json({ success: false, message: `"${name}": tier charge must be 0 or more` });
        tiers.push({ upToKm, charge });
      }
      tiers.sort((a, b) => a.upToKm - b.upToKm);
      for (let i = 1; i < tiers.length; i++) if (tiers[i].upToKm === tiers[i - 1].upToKm) return res.status(400).json({ success: false, message: `"${name}": two tiers end at ${tiers[i].upToKm} km` });
      hubs.push({ name, lat, lng, deliveryTiers: tiers, expressStore: st ? st._id : null, isActive: h.isActive !== false, freeDeliveryKm: fd, freePlatformKm: fp });
    }
    const doc = await KoyambeduSettings.findOneAndUpdate({ key: 'global' }, { $set: { hubs, maxDeliveryKm: (() => { const v = Number(req.body.maxDeliveryKm); return Number.isFinite(v) && v >= 0 ? Math.min(v, 5000) : 0; })() } }, { upsert: true, new: true, setDefaultsOnInsert: true });
    res.json({ success: true, hubs: doc.hubs, maxDeliveryKm: doc.maxDeliveryKm || 0 });
  } catch (e) { console.error('[hubs.save]', e); res.status(500).json({ success: false, message: 'Failed to save hubs' }); }
};

// GET /admin/hubs/explain?lat=&lng= — "why is delivery free here?" Shows the nearest hub, its limits and the charge a light / normal order gets.
exports.explain = async (req, res) => {
  try {
    const lat = Number(req.query.lat), lng = Number(req.query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return res.status(400).json({ success: false, message: 'Enter valid coordinates' });
    const kc = require('./koyambeduController');
    const { offerStatuses, applyFeeDiscount } = require('../utils/koyambeduFeeDiscount');
    const { distanceKm, hubName, hub } = await KoyambeduSettings.distanceFromNearestHub(lat, lng);
    const doc = await KoyambeduSettings.findOne({ key: 'global' }).select('hubs maxDeliveryKm').lean();
    const offers = await KoyambeduSettings.getOffers();
    const waiver = await KoyambeduSettings.getFeeDiscount();
    const kmR = Math.round(distanceKm * 10) / 10;
    const light = kc.computeKoyambeduCharges(distanceKm, { bunchCount: 0, nonBunchWeightKg: 5 }, hub?.deliveryTiers);
    const normal = kc.computeKoyambeduCharges(distanceKm, { bunchCount: 0, nonBunchWeightKg: 60 }, hub?.deliveryTiers);
    const w = (c) => applyFeeDiscount(c, { deliveryPercent: waiver.deliveryPercent, platformPercent: waiver.platformPercent }).deliveryCharge;
    const free = offerStatuses(offers, 1e9, distanceKm, hub).find(o => o.key === 'delivery');
    const reasons = [];
    const tier = KoyambeduSettings.tierCharge(hub?.deliveryTiers, distanceKm);
    if (tier !== null) reasons.push(`Hub tier sets the delivery charge to ₹${tier} at ${kmR} km.`);
    if (waiver.deliveryPercent > 0) reasons.push(`The global fee waiver takes ${waiver.deliveryPercent}% off delivery for EVERY customer at any distance (Offers/Fee waiver settings).`);
    if (free) reasons.push(`"Free delivery" is offered here (${kmR} km is inside the radius) — the customer must tap Apply, minimum order ₹${free.minOrder}, ${free.percent}% off.`);
    else reasons.push(`"Free delivery" offer is NOT available at ${kmR} km (outside the radius or switched off).`);
    if (doc?.maxDeliveryKm > 0 && distanceKm > doc.maxDeliveryKm) reasons.push(`Beyond the maximum delivery distance (${doc.maxDeliveryKm} km) — orders are blocked.`);
    res.json({ success: true, distanceKm: kmR, hubName, hubFreeDeliveryKm: hub?.freeDeliveryKm ?? null, offerDefaultKm: offers.freeDelivery?.maxKm || 0, offerEnabled: !!offers.freeDelivery?.enabled,
      tiers: hub?.deliveryTiers || [], globalWaiverPercent: waiver.deliveryPercent, lightOrderCharge: w(light), normalOrderCharge: w(normal), reasons,
      allHubs: (doc?.hubs || []).map(h => ({ name: h.name, active: h.isActive !== false, freeDeliveryKm: h.freeDeliveryKm ?? null })) });
  } catch (e) { console.error('[hubs.explain]', e); res.status(500).json({ success: false, message: 'Could not check this address' }); }
};
