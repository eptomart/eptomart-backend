// Tiny in-memory TTL cache with in-flight de-duplication, for PUBLIC read-only
// data (catalogue lists, slots…). Never use for per-user data.
const store = new Map(); // key -> { value, expires } | { promise }
const MAX_KEYS = 300;

async function memo(key, ttlMs, loader) {
  const hit = store.get(key);
  const now = Date.now();
  if (hit?.value !== undefined && hit.expires > now) return hit.value;
  if (hit?.promise) return hit.promise;            // someone is already loading it
  const promise = (async () => {
    try {
      const value = await loader();
      if (store.size >= MAX_KEYS) store.delete(store.keys().next().value);
      store.set(key, { value, expires: Date.now() + ttlMs });
      return value;
    } catch (e) { store.delete(key); throw e; }
  })();
  store.set(key, { promise, value: hit?.value, expires: hit?.expires || 0 });
  return promise;
}
const clear = (prefix = '') => { for (const k of [...store.keys()]) if (k.startsWith(prefix)) store.delete(k); };

module.exports = { memo, clear };
