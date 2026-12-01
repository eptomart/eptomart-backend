const test = require('node:test');
const assert = require('node:assert/strict');
const { swr, invalidate } = require('../../src/utils/ttlCache');

test('SWR-01 fresh value served without reloading; stale value served instantly then refreshed', async () => {
  let n = 0; const load = async () => ++n;
  assert.equal(await swr('t:a', 1000, 60000, load), 1);
  assert.equal(await swr('t:a', 1000, 60000, load), 1);           // fresh → no reload
  invalidate('t:a');                                               // mark stale
  assert.equal(await swr('t:a', 1000, 60000, load), 1);           // stale value returned immediately…
  await new Promise(r => setTimeout(r, 20));
  assert.equal(await swr('t:a', 1000, 60000, load), 2);           // …and the background refresh landed
});
test('SWR-02 concurrent cold requests share one load; failures are not cached', async () => {
  let n = 0; const load = async () => { n++; await new Promise(r => setTimeout(r, 10)); return 'x'; };
  const r = await Promise.all([swr('t:b', 1000, 60000, load), swr('t:b', 1000, 60000, load)]);
  assert.deepEqual(r, ['x', 'x']); assert.equal(n, 1);
  await assert.rejects(swr('t:c', 1000, 60000, async () => { throw new Error('boom'); }));
  assert.equal(await swr('t:c', 1000, 60000, async () => 'ok'), 'ok');
});
