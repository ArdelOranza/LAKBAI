/**
 * DYNAMIC spots: admin controls the app live. Always hit the network
 * (which merges server/data/admin-spots.json) — localStorage is only an
 * offline fallback, never a stale early return.
 */
import { apiUrl } from './apiBase.js';

export async function fetchSpots({ timeoutMs = 10000 } = {}){
  let local = [];
  try { local = JSON.parse(localStorage.getItem('lakbai.spots') || '[]'); } catch { local = []; }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Spots request timed out')), timeoutMs);
  try {
    const r = await fetch(apiUrl('/api/spots'), { cache: 'no-store', signal: controller.signal });
    if (!r.ok) throw new Error('spots unavailable');
    const { spots } = await r.json();
    if (Array.isArray(spots) && spots.length) {
      try { localStorage.setItem('lakbai.spots', JSON.stringify(spots)); } catch { /* full storage */ }
    }
    return Array.isArray(spots) ? spots : local;
  } catch (e) {
    // Offline: serve the last good catalogue if we have one.
    if (local.length) return local;
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** Invalidate the offline cache so the next fetch is guaranteed fresh (admin save, etc.). */
export function bustSpotsCache(){
  try { localStorage.removeItem('lakbai.spots'); } catch { /* ignore */ }
}
