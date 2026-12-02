import { haversineKm } from './geo.js';

/**
 * Durable home feed cache.
 *
 * Home's "hidden gems" come from an AI call, and the app used to re-run it on
 * every cold launch (sessionStorage dies with the WebView) — the traveler stared
 * at "Finding hidden gems for you…" again and again. This keeps the last good
 * answer on the device, scoped to the account, and lets Home paint it instantly
 * while an aged copy refreshes in the background.
 */

const VERSION = 'v1';
const STALE_MS = 30 * 60 * 1000;
// A feed belongs to the place it was built for. Two GPS fixes in the same town
// drift by a few hundred metres; a real move is kilometres. Keeping the two
// apart means jitter reuses the cache while a new town never shows the old
// town's hidden gems.
export const SAME_AREA_KM = 2;

export function homeCacheKey(user){
  return `lakbai.home.${VERSION}:${user?.id || 'anon'}`;
}

/** Order-insensitive signature of the traveler's interests. */
export function prefsSignature(prefs){
  return (Array.isArray(prefs) ? [...prefs] : []).map(String).sort().join('|');
}

/** Cached entry for this traveler **at this place**, or null when there is
 *  nothing we may trust. A different location is a miss, not a stale hit: the
 *  card row must never show another town's suggestions. */
export function readHomeCache(user, coords, prefs, now = Date.now()){
  let raw;
  try { raw = localStorage.getItem(homeCacheKey(user)); } catch { return null; }
  if (!raw) return null;
  let entry;
  try { entry = JSON.parse(raw); } catch { return null; }
  if (!entry || !Array.isArray(entry.places) || !entry.places.length) return null;
  if (entry.prefs !== prefsSignature(prefs)) return null;
  if (!entry.at || !Number.isFinite(entry.at.lng) || !Number.isFinite(entry.at.lat)) return null;
  // Location is part of what makes the answer valid.
  if (coords && Number.isFinite(coords.lng) && Number.isFinite(coords.lat)){
    const km = haversineKm(entry.at.lng, entry.at.lat, coords.lng, coords.lat);
    if (km != null && km > SAME_AREA_KM) return null;
  }
  return { places: entry.places, at: entry.at, savedAt: entry.savedAt || 0, now };
}

/** True when an entry should refresh in the background because it aged out. */
export function isStale(entry, coords, now = Date.now()){
  if (!entry) return true;
  return !(now - entry.savedAt < STALE_MS);
}

export function writeHomeCache(user, coords, prefs, places, now = Date.now()){
  if (!Array.isArray(places) || !places.length) return;
  if (!coords || !Number.isFinite(coords.lng) || !Number.isFinite(coords.lat)) return;
  try {
    localStorage.setItem(homeCacheKey(user), JSON.stringify({
      places,
      at: { lng: coords.lng, lat: coords.lat },
      prefs: prefsSignature(prefs),
      savedAt: now,
    }));
  } catch { /* storage full — the feed still works, it just won't be cached */ }
}

export function clearHomeCache(user){
  try { localStorage.removeItem(homeCacheKey(user)); } catch { /* ignore */ }
}

const normText = s => String(s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const nameTownKey = p => {
  const name = normText(p?.name);
  if (!name) return '';
  return `${name}|${normText(p?.town || p?.hint)}`;
};

/**
 * Overlay the latest photo metadata from the fresh catalogue onto cached or
 * recommended places (matching by `id`, or normalized `name` + `town`).
 */
export function hydratePhotos(places, catalogue){
  if (!Array.isArray(places)) return [];
  if (!Array.isArray(catalogue) || !catalogue.length) return places;

  const byId = new Map();
  const byNameTown = new Map();
  for (const item of catalogue){
    if (!item || typeof item !== 'object') continue;
    if (item.id != null && item.id !== '' && !byId.has(String(item.id))){
      byId.set(String(item.id), item);
    }
    const key = nameTownKey(item);
    if (key && !byNameTown.has(key)){
      byNameTown.set(key, item);
    }
  }

  return places.map(place => {
    if (!place || typeof place !== 'object') return place;
    const match = (place.id != null && place.id !== '' && byId.get(String(place.id)))
      || byNameTown.get(nameTownKey(place));
    if (!match) return place;

    const hasPhotos = Array.isArray(match.photos) && match.photos.length > 0;
    const hasPhoto = typeof match.photo === 'string' && match.photo.length > 0;
    const photos = hasPhotos
      ? [...match.photos]
      : (hasPhoto ? [match.photo] : (Array.isArray(match.photos) ? [] : place.photos));
    const photo = hasPhoto
      ? match.photo
      : (hasPhotos ? match.photos[0] : ('photo' in match ? match.photo : place.photo));
    const photoSource = 'photoSource' in match ? match.photoSource : place.photoSource;
    const photoPage = 'photoPage' in match
      ? match.photoPage
      : (photoSource === 'wikimedia' ? place.photoPage : undefined);

    return { ...place, photos, photo, photoSource, photoPage };
  });
}
