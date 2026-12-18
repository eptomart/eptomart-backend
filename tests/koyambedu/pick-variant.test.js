const test = require('node:test'); const assert = require('node:assert/strict');
const { pickVariant } = require('../../src/utils/variantPricingService');
const V = [{ fromQty: 30, toQty: 99, finalPrice: 55 }, { fromQty: 100, toQty: null, finalPrice: 50 }, { fromQty: 10, toQty: 29, finalPrice: 60 }];
test('PV-01 slab price follows quantity, including gaps and below the first tier', () => {
  const price = (q) => pickVariant(V, q).finalPrice;
  assert.equal(price(120), 50); assert.equal(price(50), 55); assert.equal(price(30), 55);
  assert.equal(price(29.5), 60);   // gap between tiers → lower tier, not the bulk price
  assert.equal(price(29), 60); assert.equal(price(10), 60);
  assert.equal(price(9.5), 60); assert.equal(price(5), 60);   // below first tier → first tier
  assert.equal(pickVariant([], 5), undefined);
});
test('PV-02 graded product: minimum is the active grade\'s first tier (Premium 5 kg, Economy 1 kg)', () => {
  const { minQtyOfVariants } = require('../../src/utils/variantPricingService');
  const premium = [{ fromQty: 5, toQty: 9, finalPrice: 60 }, { fromQty: 10, toQty: null, finalPrice: 55 }];
  const economy = [{ fromQty: 1, toQty: 9, finalPrice: 30 }, { fromQty: 10, toQty: null, finalPrice: 25 }];
  assert.equal(minQtyOfVariants(premium), 5); assert.equal(minQtyOfVariants(economy), 1); assert.equal(minQtyOfVariants([]), null);
  assert.equal(pickVariant(premium, 1).finalPrice, 60);   // never the cheapest 55
});
