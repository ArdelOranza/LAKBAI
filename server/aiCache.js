// In-process TTL cache with stale-on-error fallback and in-flight dedup.
// Purpose: protect the Gemini/DeepSeek quota (Review Focus #2) - when the AI
// provider 429s/503s, serve a slightly stale cached answer instead of burning
// retries. Values are stored newest-at-end; prune keeps the map bounded.
const MAX = 200;

function createCache(max = MAX){
  const store = new Map();    // key -> { value, at, ttl }
  const inflight = new Map(); // key -> Promise

  async function cached(key, ttl, loader, opts = {}){
    const hit = store.get(key);
    if (hit && Date.now() - hit.at < hit.ttl) return hit.value;
    if (inflight.has(key)) return inflight.get(key);

    const pending = (async () => {
      try {
        const value = await loader();
        const shouldCache = typeof opts.shouldCache === 'function' ? opts.shouldCache(value) : true;
        if (shouldCache) {
          if (store.has(key)) {
            store.delete(key);
          } else if (store.size >= max) {
            store.delete(store.keys().next().value); // oldest first
          }
          store.set(key, { value, at: Date.now(), ttl });
        }
        return value;
      } catch (e) {
        if (typeof opts.onError === 'function') opts.onError(e);
        if (hit){
          // The provider failed but a stale answer is being served - tell the
          // caller so it can arm the breaker (stale content past its TTL is not
          // the same as a live answer, and the breaker must still engage).
          if (typeof opts.onStale === 'function') opts.onStale(e);
          return hit.value; // stale value beats an outage
        }
        throw e;
      } finally {
        inflight.delete(key);
      }
    })();

    inflight.set(key, pending);
    return pending;
  }

  function clearCache(){
    store.clear();
    inflight.clear();
  }

  return { cached, clearCache };
}

const defaultCache = createCache(MAX);

module.exports = {
  cached: defaultCache.cached,
  clearCache: defaultCache.clearCache,
  createCache,
};
