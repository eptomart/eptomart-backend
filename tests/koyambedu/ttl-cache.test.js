const test = require('node:test');
const assert = require('node:assert/strict');
const { memo, clear } = require('../../src/utils/ttlCache');

test('PERF-01 loader runs once within TTL and concurrent callers share it', async () => {
  clear(); let n = 0;
  const load = async () => { n++; await new Promise(r => setTimeout(r, 20)); return n; };
  const [a, b] = await Promise.all([memo('k', 1000, load), memo('k', 1000, load)]);
  assert.equal(a, 1); assert.equal(b, 1);
  assert.equal(await memo('k', 1000, load), 1); assert.equal(n, 1);
});
test('PERF-02 expires after TTL; errors are not cached', async () => {
  clear(); let n = 0;
  await memo('e', 5, async () => ++n); await new Promise(r => setTimeout(r, 15));
  assert.equal(await memo('e', 5, async () => ++n), 2);
  await assert.rejects(memo('x', 1000, async () => { throw new Error('boom'); }));
  assert.equal(await memo('x', 1000, async () => 'ok'), 'ok');
});
