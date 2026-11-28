/**
 * Mapbox Static Images as the universal photo fallback (U14-A).
 *
 * Real dataset photos stay primary; when a place has none but does have a
 * location, we render a small static map of it instead of a blank slot, so a
 * traveler always gets a visual anchor for every recommended place.
 */

function hasCoords(lng, lat){
  const bad = v => v === null || v === undefined || typeof v === 'boolean' || (typeof v === 'string' && v.trim() === '');
  if (bad(lng) || bad(lat)) return false;
  return Number.isFinite(Number(lng)) && Number.isFinite(Number(lat));
}

/** Mapbox static map centred on the place, so cards are never imageless. */
export function staticMapThumb(lng, lat, token, { width = 600, height = 340 } = {}){
  if (!token || !hasCoords(lng, lat)) return null;
  const x = Number(lng);
  const y = Number(lat);
  const pin = `pin-s+0066FF(${x},${y})`;
  return `https://api.mapbox.com/styles/v1/mapbox/streets-v12/static/${pin}/${x},${y},14.5,0/${width}x${height}@2x?access_token=${encodeURIComponent(token)}`;
}

/** The public Mapbox token, read at call time so tests can stub the env. */
export function mapboxToken(){
  return import.meta.env?.VITE_MAPBOX_TOKEN || '';
}

/**
 * Photo hierarchy (enforced everywhere, edited JSON first):
 *   1 'json'      - curated dataset / admin-verified URL (highest trust)
 *   2 'wikimedia' - real photo found server-side via Wikimedia Commons
 *   3 'mapbox'    - static map thumbnail (last resort, when no real photo)
 */
export const PHOTO_HIERARCHY = ['json', 'wikimedia', 'mapbox'];

function isWikimedia(u){
  return /wikimedia\.org|upload\.wikimedia|commons\.wikimedia/i.test(String(u || ''));
}

function isWikiFilePage(u){
  return /\/wiki\/File:/i.test(String(u || ''));
}

function validPhotoUrl(u){
  return typeof u === 'string' && Boolean(u.trim()) && !isWikiFilePage(u);
}

function pickPhoto(place){
  if (!place || typeof place !== 'object') return null;
  const photos = Array.isArray(place.photos)
    ? place.photos.filter(validPhotoUrl).map(u => u.trim())
    : [];
  const bare = validPhotoUrl(place.photo) ? place.photo.trim() : null;
  // Hierarchy pick: prefer the highest-ranked candidate present.
  // Server sends ordered photos[]; client re-ranks defensively so array order
  // alone can never make a wikimedia map beat a json photo.
  const ranked = [...photos];
  if (bare && !ranked.includes(bare)) ranked.push(bare);
  if (!ranked.length) return null;
  const jsonPick = ranked.find(u => !isWikimedia(u));
  const wikiPick = ranked.find(u => isWikimedia(u));
  // JSON wins if it exists anywhere in the list, even if wikimedia was first
  return jsonPick || wikiPick || ranked[0];
}

/** Where this place's photo comes from, in hierarchy order. */
export function photoSource(place){
  if (!place || typeof place !== 'object') return null;
  const pick = pickPhoto(place);
  if (!pick) return 'mapbox';
  return isWikimedia(pick) ? 'wikimedia' : 'json';
}

/** First image to show for a place: honours JSON -> Wikimedia -> Mapbox. */
export function placeImage(place, token, opts){
  if (!place || typeof place !== 'object') return null;
  const pick = pickPhoto(place);
  if (pick) return pick;
  return staticMapThumb(place?.lng, place?.lat, token, opts);
}
