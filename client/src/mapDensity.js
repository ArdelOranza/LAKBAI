/**
 * Progressive map density.
 *
 * A province view cannot carry every pin: 136 coloured badges and their names
 * turn the map into wallpaper. Google Maps shows a handful of prominent places
 * when zoomed out and reveals the rest as you zoom in. This module does the
 * same, in three tiers:
 *
 *   far   (zoom < 10.5)  — the most prominent places, spread across towns
 *   mid   (10.5–12.5)    — a wider slice
 *   close (zoom ≥ 12.5)  — everything inside the chosen radius
 *
 * "Prominent" only uses fields the catalogue already has (curated source, a
 * real photo, a rating); nothing is invented. Round-robin by town keeps the
 * far view from clustering every pin in one municipality.
 */

export const PIN_MID_ZOOM = 10.5;
export const PIN_DETAIL_ZOOM = 12.5;

/** Maximum pins per tier; the close tier is uncapped. */
const CAPS = [24, 60, Infinity];

/** 0 = far, 1 = mid, 2 = close. */
export function pinTier(zoom){
  if (!Number.isFinite(zoom)) return 2;
  if (zoom >= PIN_DETAIL_ZOOM) return 2;
  if (zoom >= PIN_MID_ZOOM) return 1;
  return 0;
}

/** A stable prominence score from data we actually have. */
function score(place){
  let s = 0;
  // Curated spots outrank imported dataset rows.
  if (place?.sourceKind === 'spot') s += 1000;
  const photos = Array.isArray(place?.photos) ? place.photos : [];
  if (place?.photo || photos.length) s += 100;
  const rating = Number(place?.rating);
  if (Number.isFinite(rating)) s += rating;
  return s;
}

const townOf = p => String(p?.town || p?.address || '').trim().toLowerCase();

/**
 * Interleave towns so a cap samples the whole province instead of one beach
 * town. Within a town the ranked order is preserved.
 */
function spreadByTown(ranked){
  const towns = new Map();
  for (const p of ranked){
    const key = townOf(p) || '—';
    if (!towns.has(key)) towns.set(key, []);
    towns.get(key).push(p);
  }
  const out = [];
  let added = true;
  while (added){
    added = false;
    for (const bucket of towns.values()){
      if (bucket.length){
        out.push(bucket.shift());
        added = true;
      }
    }
  }
  return out;
}

/**
 * The pins to draw at a tier. Returns the input unchanged when it already fits
 * or the tier is uncapped.
 */
export function densityFor(places, tier){
  const list = Array.isArray(places) ? places : [];
  const cap = CAPS[tier] ?? Infinity;
  if (!Number.isFinite(cap) || list.length <= cap) return list;
  const ranked = [...list].sort((a, b) => score(b) - score(a));
  return spreadByTown(ranked).slice(0, cap);
}
