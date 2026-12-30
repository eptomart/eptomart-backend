// HSN guesses, the start-up refresh and the admin review list
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeRes, chain } = require('./helpers');
const { guessHsn } = require('../../src/utils/expressHsn');
const P = require('../../src/models/ExpressProduct');
const svc = require('../../src/services/expressHsnService');

test('HS-10 what a product IS decides the code, not the first ingredient in its name', () => {
  const want = {
    'Coconut Oil 1L': '1513', 'Groundnut Oil': '1508', 'Fresh Coconut': '0801', 'Sweet Potato': '0714', Potato: '0701', Butter: '0405', 'Butter Beans': '0708',
    'Butter Fruit': '0804', Buttermilk: '0403', Ghee: '0405', Paneer: '0406', Curd: '0403', 'Cow Milk': '0401', 'Tomato Ketchup': '2103', 'Orange Juice': '2009',
    'Mango Juice': '2009', Ginger: '0910', 'Black Pepper': '0904', 'Red Chilli Powder': '0904', 'Green Chilli': '0709', 'Dried Red Chilli': '0904', 'Chicken Masala': '0910', 'Coriander Leaves': '0709',
    'Coriander Seeds': '0909', 'Toor Dal': '0713', 'Green Gram': '0713', 'Bitter Gourd': '0709', 'Banana Flower': '0709', Papaya: '0807', Pineapple: '0804', Tomatoes: '0702', 'Garlic Cloves': '0703', 'Atta 5kg': '1101',
  };
  for (const [n, c] of Object.entries(want)) assert.equal(guessHsn(n, ''), c, n);
});
test('HS-11 unclear products are left blank, even inside a vegetable category', () => {
  for (const n of ['Dish Soap', 'Lemon Dish Wash', 'Coconut Hair Oil', 'Potato Chips', 'Chips 100 gram', 'Lemon Rice', 'Mango Pickle', 'Fruit Gift Basket', 'Pumpkin Seeds', 'Almond Milk', 'Fish Fry', 'Xyz 123'])
    assert.equal(guessHsn(n, ''), null, n);
  assert.equal(guessHsn('Potato Chips', 'Vegetables'), null);
  assert.equal(guessHsn('Kovakkai', 'Vegetables'), '0709');
  assert.equal(guessHsn('', 'Vegetables'), null);
});
test('HS-12 unknown product saves with a blank code; a store copy keeps the guessed flag', async () => {
  const a = new P({ name: 'Dish Soap', unit: 'piece', procurementBaseCost: 1 }); await a.validate();
  assert.equal(a.hsnCode, null); assert.equal(a.hsnAuto, false);
  const b = new P({ name: 'Tomato', unit: 'kg', procurementBaseCost: 1, hsnCode: '0702', hsnAuto: true }); await b.validate();
  assert.equal(b.hsnAuto, true);
});
test('HS-13 refresh corrects old guesses, blanks unknowns, reads Koyambedu names, and skips correct ones', async () => {
  const writes = []; let filter;
  P.find = (f) => { filter = f; return chain([
    { _id: 1, name: 'Coconut Oil', hsnCode: '0801', hsnAuto: true },
    { _id: 2, name: 'Soap', hsnCode: '0709', hsnAuto: true },
    { _id: 3, koyambeduProduct: { name: 'Banana', category: { name: 'Fruits' } }, hsnCode: '0709', hsnAuto: true },
    { _id: 4, name: 'Tomato', hsnCode: '0702', hsnAuto: true },
    { _id: 5, name: 'Onion', hsnCode: null },
  ]); };
  P.updateOne = async (q, u) => { writes.push([q, u.$set]); return { modifiedCount: 1 }; };
  assert.equal(await svc.refreshGuesses(), 4);
  assert.deepEqual(writes, [
    [{ _id: 1, hsnCode: '0801' }, { hsnCode: '1513', hsnAuto: true }],
    [{ _id: 2, hsnCode: '0709' }, { hsnCode: null, hsnAuto: false }],
    [{ _id: 3, hsnCode: '0709' }, { hsnCode: '0803', hsnAuto: true }],
    [{ _id: 5, hsnCode: null }, { hsnCode: '0703', hsnAuto: true }],
  ]);
  assert.deepEqual(filter.$or[0], { hsnAuto: true });   // confirmed codes are only reachable here if invalid
});
test('HS-14 review list shows missing first; confirming clears the flag; bad codes are refused', async () => {
  const adm = require('../../src/controllers/expressAdminController');
  P.find = () => chain([{ _id: 1, name: 'Tomato', hsnCode: '0702', hsnAuto: true, ownerStore: { name: 'Store A' } }, { _id: 2, name: 'Soap', hsnCode: null }]);
  let res = fakeRes(); await adm.adminHsnReview({}, res);
  assert.equal(res.body.missing, 1); assert.equal(res.body.guessed, 1); assert.equal(res.body.rows[0].name, 'Soap'); assert.equal(res.body.rows[1].store, 'Store A');
  let set; P.findByIdAndUpdate = (id, u) => { set = u.$set; return chain({ _id: id, ...u.$set }); };
  res = fakeRes(); await adm.adminConfirmHsn({ params: { productId: 2 }, body: { hsnCode: '3401' } }, res);
  assert.equal(res.statusCode, 200); assert.deepEqual(set, { hsnCode: '3401', hsnAuto: false });
  res = fakeRes(); await adm.adminConfirmHsn({ params: { productId: 2 }, body: { hsnCode: 'abc' } }, res); assert.equal(res.statusCode, 400);
});
