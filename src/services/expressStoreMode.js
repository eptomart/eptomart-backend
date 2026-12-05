// "Online-only, always in stock" stores (e.g. the Koyambedu store). Set by the authorised super admin only.
//  • stock never runs out by itself: orders don't deduct it and customers can always add items
//  • the only way an item goes out of stock is the owner/admin stocking it out (ExpressStoreProduct.manualOut)
//  • no counter / POS selling at all
const ExpressStore = require('../models/ExpressStore');
const { memo, invalidate } = require('../utils/ttlCache');

const UNLIMITED = 999999;
const mongoose = require('mongoose');
// Fail-safe: no DB connection / any error → treat as a normal store (never block an order because of this check)
const isAlwaysInStock = (storeId) => (storeId && mongoose.connection.readyState === 1 || process.env.NODE_ENV === 'test-mode-check')
  ? memo(`express:ais:${storeId}`, 30_000, async () => !!(await ExpressStore.findById(storeId).select('alwaysInStock').lean())?.alwaysInStock).catch(() => false)
  : Promise.resolve(false);
/** Mutates store-product docs: unlimited stock unless stocked out. Returns true when the store is in this mode. */
async function applyStock(storeId, sps) {
  if (!(await isAlwaysInStock(storeId))) return false;
  for (const sp of sps || []) if (sp) sp.stockQty = sp.manualOut ? 0 : UNLIMITED;
  return true;
}
const clearModeCache = (storeId) => { try { invalidate(`express:ais:${storeId}`); require('../utils/ttlCache').clear(`express:ais:${storeId}`); } catch { /* ignore */ } };

module.exports = { UNLIMITED, isAlwaysInStock, applyStock, clearModeCache };
