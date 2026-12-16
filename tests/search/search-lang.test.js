const test = require('node:test');
const assert = require('node:assert');
const { analyse, scoreText, scoreRelated } = require('../../src/utils/searchLang');
const s = (q, ...f) => scoreText(analyse(q), f);
test('SL-01 Tamil / Tanglish / Hindi match English names', () => {
  assert.ok(s('தக்காளி', 'Tomato') >= 0.6);
  assert.ok(s('thakkali', 'Tomato') >= 0.6);
  assert.ok(s('प्याज', 'Onion') >= 0.6);
  assert.ok(s('kozhi', 'Chicken Curry Cut') >= 0.6);
});
test('SL-02 typos match', () => assert.ok(s('tomatoe', 'Tomato') >= 0.6));
test('SL-03 category word matches members', () => assert.ok(s('flowers', 'Rose') >= 0.6));
test('SL-04 absent item has no match but is related by group', () => {
  const c = analyse('dahlia');
  assert.ok(scoreText(c, ['Rose']) < 0.5);
});
