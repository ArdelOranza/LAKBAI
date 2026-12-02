import { aiBegin, aiEnd } from './aiActivity.js';
import { sessionGet, sessionSet } from './sessionCache.js';
import { apiUrl } from './apiBase.js';
async function readError(r){
  try {
    const body = await r.json();
    return body.error || 'request failed';
  } catch {
    return r.statusText || 'request failed';
  }
}

/** fetch() that marks the request as AI activity for the whole round trip.
 *  `timeoutMs` bounds a hung request so the composer never freezes forever;
 *  pass a signal from the caller for an explicit cancel button. */
async function aiFetch(url, init, { timeoutMs = 60000, signal } = {}){
  aiBegin();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Request timed out')), timeoutMs);
  const onAbort = () => controller.abort(signal?.reason);
  if (signal){
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    const r = await fetch(url, { ...init, signal: controller.signal });
    if (!r.ok) throw new Error(await readError(r));
    return await r.json();
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
    aiEnd();
  }
}

/** Fast non-AI search against /api/search with a 5s timeout and no AI spinner. */
export async function fastSearch(query, proximity, signal){
  const q = String(query || '').trim();
  if (!q) return { places: [] };
  const params = new URLSearchParams({ q });
  if (proximity) params.set('proximity', proximity);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Search timed out')), 5000);
  const onAbort = () => controller.abort(signal?.reason);
  if (signal){
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    const r = await fetch(apiUrl('/api/search?' + params), { cache: 'no-store', signal: controller.signal });
    if (!r.ok) throw new Error(await readError(r));
    const data = await r.json();
    return { places: Array.isArray(data?.places) ? data.places : [] };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

export async function recommend(message, proximity, prefs = [], signal){
  return aiFetch(
    apiUrl('/api/recommend'),
    { method:'POST', headers:{ 'Content-Type':'application/json' }, body: JSON.stringify({ message, proximity, preferences: prefs }) },
    { signal },
  );
}
export async function chat(message, proximity, signal, extra = {}){
  const body = { message, proximity };
  // The traveler profile is optional: a signed-out guest still gets the time,
  // and an old caller that passes no fourth argument sends exactly what it did
  // before.
  if (extra.context) body.context = extra.context;
  if (extra.hasFix === false) body.hasFix = false;
  return aiFetch(
    apiUrl('/api/chat'),
    { method:'POST', headers:{ 'Content-Type':'application/json' }, body: JSON.stringify(body) },
    { signal },
  );
}
export async function itineraryFromSaved(names, hours = 8, startHour = 9, proximity = ''){
  // The radius depends on the fix, so the cache key must too: a plan generated
  // in Bolinao must never be reopened as if it were near Lingayen.
  const key = `lakbai.plan:${names.join('|')}:${hours}:${startHour}@${proximity || 'no-location'}`;
  const hit = sessionGet(key);
  if (hit) return hit;
  const plan = await aiFetch(
    apiUrl('/api/plan'),
    { method:'POST', headers:{ 'Content-Type':'application/json' }, body: JSON.stringify({ message: 'A day trip in Pangasinan visiting: ' + names.join(', '), hours, startHour, proximity }) },
  );
  sessionSet(key, plan);
  return plan;
}
