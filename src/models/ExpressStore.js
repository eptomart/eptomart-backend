// ============================================
// EPTOMART EXPRESS — Store Model
// Completely separate from Koyambedu Daily / EptoFresh / Uzhavar / Fruit
// Baskets. A physical retail store location that fulfils Eptomart Express
// (same-day delivery) orders for customers nearest to it.
// ============================================
const mongoose = require('mongoose');

const expressStoreSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, 'Store name is required'],
    trim: true,
  },
  code: {
    // Short unique slug, e.g. VALASARAVAKKAM, KOYAMBEDU, MEDAVAKKAM
    type: String,
    required: true,
    unique: true,
    uppercase: true,
    trim: true,
  },
  address: { type: String, trim: true },
  city: { type: String, trim: true, default: 'Chennai' },
  pincode: { type: String, trim: true },
  location: {
    // Store's own pinned coordinates — used for nearest-store distance calc
    lat: { type: Number, required: true },
    lng: { type: Number, required: true },
  },
  // Store Manager assigned to run this store (one per store)
  storeManager: { type: mongoose.Schema.Types.ObjectId, ref: 'ExpressStoreManager', default: null },
  // GST / billing profile — set ONCE by the owner and used on every customer
  // invoice issued on behalf of this store. After the first final invoice is
  // issued the profile is locked (only super admin can change it).
  gst: {
    registered:   { type: Boolean, default: false },
    gstin:        { type: String, trim: true, uppercase: true, default: null },
    legalName:    { type: String, trim: true, default: null },
    tradeName:    { type: String, trim: true, default: null },
    address:      { type: String, trim: true, default: null },
    pincode:      { type: String, trim: true, default: null },
    stateCode:    { type: String, trim: true, default: null },   // 2-digit GST state code
    pan:          { type: String, trim: true, uppercase: true, default: null },
    fssai:        { type: String, trim: true, default: null },
    defaultGstRate:  { type: Number, default: 0, min: 0, max: 28 },  // applied to products with no own rate
    deliveryGstRate: { type: Number, default: 18, min: 0, max: 28 }, // GST on the delivery charge (SAC 9965)
    hsnDefault:   { type: String, trim: true, default: '0709' },
    invoicePrefix:  { type: String, trim: true, uppercase: true, default: null },
    invoiceCounter: { type: Number, default: 0 },
    completedAt:  { type: Date, default: null },
    lockedAt:     { type: Date, default: null },
  },
  // WhatsApp numbers (10-digit) that receive an alert for every order event at
  // this store: new order, confirmed, preparing, out for delivery, delivered,
  // cancelled. Set by the store owner.
  notifyPhones: { type: [String], default: [] },
  // Master ON/OFF — when off, store is excluded from nearest-store routing
  // and from receiving new Express orders. Toggled by Store Manager or Admin.
  isActive: { type: Boolean, default: true },
  // Separate ON/OFF for the customer-facing ONLINE shop only — independent
  // of isActive above. Lets admin keep a store open for in-person/POS
  // business while hiding it from the Express app's store list and online
  // catalogue (or the reverse). Does not affect POS, the manager dashboard,
  // or inventory in any way.
  onlineShopEnabled: { type: Boolean, default: true },
  // Temporary "hold" — for when the store is swamped with existing orders
  // and needs a short pause on new ones, without going fully inactive or
  // disappearing from the online shop. Customers still see the store (so it
  // doesn't vanish confusingly) but see a "we'll be back shortly" banner and
  // cannot add items to cart or check out until this is turned off again.
  isPaused: { type: Boolean, default: false },
  // Online-only store whose stock never runs out unless the owner/admin stocks an item out. No counter/POS.
  // Set only by the authorised super admin (see expressStoreMode service).
  alwaysInStock: { type: Boolean, default: false },
  pauseMessage: { type: String, trim: true, default: null },
  // How this store's shop looks to customers (set by the owner or admin). All optional.
  shopLayout: {
    view:          { type: String, enum: ['grid', 'list'], default: 'grid' },          // product cards: grid or one-per-row list
    columns:       { type: Number, enum: [2, 3], default: 2 },                          // grid columns on phones/tablets
    categoryStyle: { type: String, enum: ['chips', 'sections', 'tiles'], default: 'chips' }, // chips = filter pills, sections = all categories stacked with headings, tiles = picture tiles
    homeStyle:     { type: String, enum: ['classic', 'app'], default: 'classic' },     // classic = list/grid page; app = Swiggy/Zomato-style home (hero, category circles, deal rails)
    animations:    { type: Boolean, default: true },                                    // blinking offers, pop-in, shimmer
    categoryOrder: { type: [String], default: [] },                                     // names, first = top
    hiddenCategories: { type: [String], default: [] },                                  // hidden from the shop
  },
  // Why this store switched a category / sub-store off (predefined reason text, shown to customers who have it in the cart)
  closures: { type: [{ _id: false, kind: String, key: String, reason: String, at: Date, by: String }], default: [] },
  // Soft-delete flag — archived stores never appear anywhere
  isArchived: { type: Boolean, default: false },
  // Per-store delivery slot configuration. Each store can enable/disable
  // individual same-day time windows independently (e.g. a smaller store
  // might only staff 9am-6pm), and can separately opt in to offering a
  // next-day delivery option alongside same-day. Windows carry their own
  // startHour/endHour/label so admin can edit the wording per store too,
  // without touching any other store's configuration.
  deliverySlots: {
    windows: {
      type: [{
        startHour: { type: Number, required: true, min: 0, max: 23 },
        endHour:   { type: Number, required: true, min: 1, max: 24 },
        label:     { type: String, required: true, trim: true },
        enabled:   { type: Boolean, default: true },
      }],
      default: () => ([
        { startHour: 9,  endHour: 12, label: '9:00 AM - 12:00 PM', enabled: true },
        { startHour: 12, endHour: 15, label: '12:00 PM - 3:00 PM', enabled: true },
        { startHour: 15, endHour: 18, label: '3:00 PM - 6:00 PM', enabled: true },
        { startHour: 18, endHour: 21, label: '6:00 PM - 9:00 PM', enabled: true },
      ]),
    },
    // When true, the checkout page also offers every enabled window for
    // tomorrow (not just today's remaining windows) for customers who'd
    // rather schedule ahead than wait for same-day delivery. Defaults to
    // true so a store nobody has configured yet never dead-ends with zero
    // delivery options once today's windows run out — admin can switch a
    // specific store to same-day-only from the Delivery Slots panel.
    nextDayEnabled: { type: Boolean, default: true },
  },
  // Per-store minimum-order delivery fee rule. Applies irrespective of the
  // customer's distance from the store (a nearby customer ordering below
  // the minimum is charged exactly like a far one) — distance has its own,
  // separate surcharge below. Defaults mirror the previous global
  // ExpressMarginConfig values so behaviour for unconfigured stores is
  // unchanged until admin tunes a specific store.
  deliveryFeeConfig: {
    minOrderForFreeDelivery: { type: Number, default: 199, min: 0 },
    deliveryFeeBelowMinimum: { type: Number, default: 29, min: 0 },
    // Hard cutoff beyond which this store won't deliver at all — null means
    // "not configured for this store", so resolveDeliveryFeeConfig falls
    // back to the global ExpressMarginConfig.maxDeliveryDistanceKm. Admin
    // can still override it per store (e.g. a busier store with its own
    // delivery fleet might serve a wider radius than the platform default).
    maxDeliveryDistanceKm: { type: Number, default: null, min: 0 },
    // Distance-based delivery SURCHARGE, layered on top of the value-based
    // fee above, not a replacement for it. The first freeDeliveryDistanceKm
    // of distance costs nothing extra; every full distanceStepKm beyond that
    // adds one more distanceChargePerStep to the delivery fee. Example from
    // the business requirement: first 5km free, then +₹18 for every
    // additional 2km (so 6km → one step → +₹18, 8km → two steps → +₹36).
    // distanceChargePerStep defaults to 0 (i.e. disabled) so an unconfigured
    // store's delivery fee behaves exactly as before — purely value-based.
    freeDeliveryDistanceKm: { type: Number, default: 5, min: 0 },
    distanceStepKm: { type: Number, default: 2, min: 0.1 },
    distanceChargePerStep: { type: Number, default: 0, min: 0 },
    // Minimum order VALUE by distance, set by the store ("within X km → at least ₹Y"). Empty = no minimum order.
    // A customer beyond the last row needs the last row's amount. See expressPricingService.minOrderForDistance.
    minOrderTiers: {
      type: [{ _id: false, maxDistanceKm: { type: Number, required: true, min: 0 }, minOrderValue: { type: Number, required: true, min: 0 } }],
      default: [],
    },
    // This store's own delivery-TIME tiers ("within X km → Y minutes"). Empty = use the platform
    // default tiers from ExpressMarginConfig. Set by the store owner or admin.
    deliveryTimeTiers: {
      type: [{ _id: false, maxDistanceKm: { type: Number, required: true, min: 0 }, etaMinutes: { type: Number, required: true, min: 1 } }],
      default: [],
    },
  },
  // Multi-category SUB-STORES inside this store (Proteins, Flowers, Fruits & Vegetables…). Off by default, so every
  // existing store behaves exactly as before. Definitions live in ExpressSubStore; this is the per-store switch,
  // layout and the list of sub-stores this store may use (with its own order / banner overrides).
  // Delivery rule for the MAIN shop (items not inside a sub-store). same_day = today's slots / Quick Delivery (default) ·
  // prebook = same-day OFF, customers pick a future date ≥ minDays away · both = customer chooses.
  mainDelivery: {
    mode:    { type: String, enum: ['same_day', 'prebook', 'both'], default: 'same_day' },
    minDays: { type: Number, default: 1, min: 1, max: 14 },
    maxDays: { type: Number, default: 3, min: 1, max: 30 },
  },
  subStores: {
    enabled: { type: Boolean, default: false },
    layout: { type: String, enum: ['cards', 'banners', 'grid'], default: 'cards' },
    ownerCanEditBanner:   { type: Boolean, default: false },   // owner may change the banner/thumbnail of their sub-stores
    ownerCanMoveProducts: { type: Boolean, default: true },    // owner may move products between sub-stores
    assignments: {
      type: [{
        _id: false,
        subStore:  { type: mongoose.Schema.Types.ObjectId, ref: 'ExpressSubStore', required: true },
        isVisible: { type: Boolean, default: true },           // false = hidden from customers at this store
        separateCheckout: { type: Boolean, default: null },    // null = follow the sub-store's default; true/false = this store's own choice
        deliveryMode: { type: String, enum: ['same_day', 'prebook', 'both'], default: 'same_day' },   // prebook = future date only (always its own checkout); both = customer chooses same-day OR a future date
        prebookMinDays: { type: Number, default: 1, min: 1, max: 14 },   // earliest delivery: N days from today
        prebookMaxDays: { type: Number, default: 3, min: 1, max: 30 },   // furthest delivery: N days from today
        featured:  { type: Boolean, default: false },
        sortOrder: { type: Number, default: 0 },
        banner:    { type: String, default: '' },              // store-specific banner (overrides the definition's)
        thumbnail: { type: String, default: '' },
      }],
      default: [],
    },
  },
  // Who last flipped isActive, and when — for the audit trail (section 22)
  lastStatusChange: {
    by: { type: String, default: null },        // 'admin' | 'store_manager'
    byName: { type: String, default: null },
    at: { type: Date, default: null },
  },
  notes: { type: String, trim: true },
}, { timestamps: true });

expressStoreSchema.index({ isActive: 1, isArchived: 1 });
expressStoreSchema.index({ 'location.lat': 1, 'location.lng': 1 });

module.exports = mongoose.model('ExpressStore', expressStoreSchema);
