/**
 * The festival list the traveller app reads.
 *
 * The server owns the merged list: the 30 curated festivals plus whatever an
 * admin added, edited or deleted in the admin app. The bundled `FESTIVALS`
 * array is the offline fallback, so events still render before the fetch lands
 * or when the API is unreachable.
 */
import { apiUrl } from './apiBase.js';
import { FESTIVALS } from './festivals.js';

const KEY = 'lakbai.festivals';

function readLocal(){
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}

function writeLocal(list){
  try { globalThis.localStorage?.setItem(KEY, JSON.stringify(list)); } catch { /* full / blocked */ }
}

/** Last fetched list, or the curated bundle when nothing has been cached. */
export function readCachedFestivals(){
  const cached = readLocal();
  return cached.length ? cached : FESTIVALS;
}

/** Network-first festival list. Never throws: failure falls back to cache/bundle. */
export async function fetchFestivals({ fetchImpl, timeoutMs = 8000 } = {}){
  const doFetch = fetchImpl || ((...a) => fetch(...a));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Festivals request timed out')), timeoutMs);
  try {
    const r = await doFetch(apiUrl('/api/festivals'), { signal: controller.signal, cache: 'no-store' });
    if (!r.ok) throw new Error('festivals unavailable');
    const body = await r.json();
    const list = Array.isArray(body?.festivals) ? body.festivals : [];
    if (list.length) writeLocal(list);
    return list;
  } catch {
    return readCachedFestivals();
  } finally {
    clearTimeout(timer);
  }
}