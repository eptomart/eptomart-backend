// Keeps Express HSN codes honest: re-checks guessed codes, and gives admins the list that still needs a person to look at it.
// A code somebody entered or confirmed (hsnAuto: false) is never touched.
const ExpressProduct = require('../models/ExpressProduct');
const { guessHsn, valid } = require('../utils/expressHsn');

const LINKED = { path: 'koyambeduProduct', select: 'name category', populate: { path: 'category', select: 'name' } };
const NEEDS_REVIEW = { $or: [{ hsnAuto: true }, { hsnCode: null }, { hsnCode: { $not: /^\d{4,8}$/ } }] };

// Koyambedu-linked products keep their name and category on the linked product.
const nameOf = (p) => p.nameOverride || p.name || p.koyambeduProduct?.name || '';
const categoryOf = (p) => p.category || p.koyambeduProduct?.category?.name || '';

/** Runs at start-up. Fills missing codes and corrects earlier guesses; unclear products are left blank. Returns how many changed. */
async function refreshGuesses() {
  const products = await ExpressProduct.find(NEEDS_REVIEW).select('name nameOverride category koyambeduProduct hsnCode hsnAuto').populate(LINKED).lean();
  let changed = 0;
  for (const p of products) {
    const code = guessHsn(nameOf(p), categoryOf(p));
    if ((p.hsnCode ?? null) === code && !!p.hsnAuto === !!code) continue;
    // Matching on the old code means an edit made meanwhile always wins.
    const r = await ExpressProduct.updateOne({ _id: p._id, hsnCode: p.hsnCode ?? null }, { $set: { hsnCode: code, hsnAuto: !!code } });
    changed += r?.modifiedCount || 0;
  }
  return changed;
}

/** Products whose code is blank or only guessed. */
async function listForReview() {
  const products = await ExpressProduct.find(NEEDS_REVIEW).select('name nameOverride category koyambeduProduct hsnCode hsnAuto ownerStore isActive')
    .populate([LINKED, { path: 'ownerStore', select: 'name' }]).lean();
  const rows = products.map((p) => ({
    productId: p._id, name: nameOf(p), category: categoryOf(p) || null, store: p.ownerStore?.name || null, isActive: p.isActive !== false,
    hsnCode: valid(p.hsnCode) ? p.hsnCode : null, status: valid(p.hsnCode) ? 'guessed' : 'missing',
  })).sort((a, b) => (a.status === b.status ? a.name.localeCompare(b.name) : a.status === 'missing' ? -1 : 1));
  return { rows, missing: rows.filter((r) => r.status === 'missing').length, guessed: rows.filter((r) => r.status === 'guessed').length };
}

/** A person confirmed or corrected the code: it is no longer a guess. */
async function confirmCode(productId, hsnCode) {
  return ExpressProduct.findByIdAndUpdate(productId, { $set: { hsnCode: String(hsnCode).trim(), hsnAuto: false } }, { new: true }).select('name nameOverride hsnCode hsnAuto').lean();
}

module.exports = { refreshGuesses, listForReview, confirmCode };
