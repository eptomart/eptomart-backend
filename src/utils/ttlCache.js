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
/**
 * Stale-while-revalidate: a value younger than freshMs is returned as is; an older one (up to staleMs)
 * is returned INSTANTLY while a refresh runs in the background; only a missing/too-old one waits.
 * invalidate() marks entries stale (instead of deleting) so users never wait on a cold rebuild.
 */
const refreshing = new Map();
async function swr(key, freshMs, staleMs, loader) {
  const hit = store.get(key);
  const now = Date.now();
  let age = hit?.value !== undefined ? now - (hit.at || 0) : Infinity;
  if (hit?.stale && age < staleMs) age = freshMs;   // invalidated: serve it, but refresh now
  const refresh = () => {
    if (refreshing.has(key)) return refreshing.get(key);
    const p = (async () => {
      try {
        const value = await loader();
        if (store.size >= MAX_KEYS) store.delete(store.keys().next().value);
        store.set(key, { value, expires: Date.now() + staleMs, at: Date.now() });
        return value;
      } finally { refreshing.delete(key); }
    })();
    refreshing.set(key, p);
    return p;
  };
  if (age < freshMs) return hit.value;
  if (age < staleMs) { refresh().catch(() => {}); return hit.value; }
  return refresh();
}
const invalidate = (prefix = '') => { for (const [k, v] of store) if (k.startsWith(prefix) && v.value !== undefined) v.stale = true; };
const clear = (prefix = '') => { for (const k of [...store.keys()]) if (k.startsWith(prefix)) store.delete(k); };

module.exports = { memo, swr, invalidate, clear };
