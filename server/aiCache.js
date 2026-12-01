// In-process TTL cache with stale-on-error fallback and in-flight dedup.
// Purpose: protect the Gemini/DeepSeek quota (Review Focus #2) - when the AI
// provider 429s/503s, serve a slightly stale cached answer instead of burning
// retries. Values are stored newest-at-end; prune keeps the map bounded.
const MAX = 200;

function createCache(max = MAX){
  const store = new Map();    // key -> { value, at, ttl }
  const inflight = new Map(); // key -> Promise
  let generation = 0;

  async function cached(key, ttl, loader, opts = {}){
    const hit = store.get(key);
    if (hit && Date.now() - hit.at < hit.ttl) return hit.value;
    if (inflight.has(key)) return inflight.get(key);

    const gen = generation;
    const pending = (async () => {
      try {
        const value = await loader();
        const shouldCache = typeof opts.shouldCache === 'function' ? opts.shouldCache(value) : true;
        if (shouldCache && generation === gen) {
          if (store.has(key)) {
            store.delete(key);
          } else if (store.size >= max) {
            store.delete(store.keys().next().value); // oldest first
          }
          store.set(key, { value, at: Date.now(), ttl });
        }
        return value;
      } catch (e) {
        if (hit){
          if (typeof opts.onStale === 'function') opts.onStale(e);
          else if (typeof opts.onError === 'function') opts.onError(e);
          return hit.value; // stale value beats an outage
        }
        if (typeof opts.onError === 'function') opts.onError(e);
        throw e;
      } finally {
        if (inflight.get(key) === pending) inflight.delete(key);
      }
    })();

    inflight.set(key, pending);
    return pending;
  }

  function clearCache(){
    generation += 1;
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
