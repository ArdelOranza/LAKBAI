// The one place list the map and the browse screens share.
//
// Until now the map drew curated spots from /api/spots and dataset rows from
// /api/recommend, while Dining only read /api/spots — so the map showed
// restaurants the Dining list could never contain. This module joins both into
// a single catalogue (curated + admin + community spots, then every dataset row
// that owns a real coordinate) so both screens read the same source.
//
// Rows without a coordinate are dropped: they cannot be pinned, and a list that
// carries a place the map cannot show is the same desync in the other direction.
// Payloads are projected to the card shape (no full review lists / scrape
// provenance) so a ~350-place catalogue stays small enough to cache on-device.
const fs = require('fs');
const { allEntries, datasetSig, photoFields, normalizedName, canonicalTown, tokens } = require('./dataset.js');
const adminSpots = require('./adminSpots.js');
const adminPhotos = require('./adminPhotos.js');
const spotList = require('./spotList.js');
const { haversineKm, parseProximity } = require('./location.js');

// `Number(null)` is 0, so a blank coordinate must be rejected before coercion —
// otherwise a row with no point lands at 0,0 and still becomes a pin.
const num = v => (v === null || v === undefined || v === '' ? NaN : Number(v));
const hasPoint = p => Boolean(p) && Number.isFinite(num(p.lat)) && Number.isFinite(num(p.lng));

/** A rating as a number in 1..5, or null — never 0 for "unknown". */
function ratingOf(value){
  const n = Number(value);
  return Number.isFinite(n) && n > 0 && n <= 5 ? n : null;
}

function placeKey(p){
  return `${normalizedName(p && p.name)}|${canonicalTown(p && p.town)}`;
}

function leanSpot(s){
  const rawPhotos = Array.isArray(s.photos)
    ? s.photos
    : (typeof s.photo === 'string' && s.photo.trim() ? [s.photo] : []);
  const pf = photoFields(rawPhotos);
  return {
    id: s.id,
    name: s.name,
    town: s.town || '',
    lng: Number(s.lng),
    lat: Number(s.lat),
    categories: Array.isArray(s.categories) ? s.categories.slice() : [],
    rating: ratingOf(s.rating),
    fees: s.fees != null ? s.fees : (s.price != null ? s.price : null),
    address: s.address || '',
    description: s.blurb || s.description || '',
    festival: s.festival || '',
    photos: pf.photos,
    photo: pf.photo,
    photoSource: s.photoSource || pf.photoSource,
    sourceKind: s.community ? 'community' : 'spot',
  };
}

function leanEntry(e){
  return {
    id: e.id,
    name: e.name,
    town: e.town || '',
    lng: Number(e.lng),
    lat: Number(e.lat),
    categories: Array.isArray(e.categories) ? e.categories.slice() : [],
    rating: ratingOf(e.rating),
    reviews: e.reviews || '',
    fees: e.price || null,
    address: e.address || '',
    description: e.description || '',
    festival: e.festival || '',
    activities: Array.isArray(e.activities) ? e.activities.slice() : [],
    ...photoFields(e.photos),
    sourceKind: 'dataset',
  };
}

const GENERIC_WORDS = new Set([
  'pangasinan','city','town','municipality','barangay','brgy','the','and','of','in','at','de','del','la','las','san','santa','sto','st','saint','our','lady','park','plaza','beach','white','sand','resort','hotel','restaurant','cafe','coffee','church','parish','basilica','cathedral','shrine','falls','river','cave','island','islands','national','provincial','public','center','area','grounds','view','house','memorial','heritage','museum','baywalk','trail','adventure','spring','springs','hot','cold','hotspring','eco','sm','central','mall','drive','thru','branch',
]);

function coreName(name){
  return String(name || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(?:white\s+sand|white|public|area|grounds|the|in\s+[a-z]+)\b/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function sigWords(name){
  return coreName(name).split(' ').filter(w => w.length >= 3 && !GENERIC_WORDS.has(w));
}

function samePlace(a, b){
  if (placeKey(a) === placeKey(b)) return true;
  const ta = canonicalTown(a && a.town);
  const tb = canonicalTown(b && b.town);
  if (ta && tb && ta !== tb) return false;
  const ca = coreName(a.name);
  const cb = coreName(b.name);
  if (!ca || !cb) return false;
  if (ca === cb) return true;
  if (/manaoag/i.test(a.name) && /manaoag/i.test(b.name) && /basilica|church/i.test(a.name) && /basilica|church/i.test(b.name)) return true;
  const km = haversineKm(a.lng, a.lat, b.lng, b.lat);
  if (km == null || km > 1.5) return false;
  if (ca.length >= 6 && cb.length >= 6 && (ca.includes(cb) || cb.includes(ca))) return true;
  // Require close distance (< 300m) + shared distinctive words (avoids merging mall tenants)
  if (km <= 0.3){
    const wa = new Set(sigWords(a.name));
    const wb = sigWords(b.name);
    const shared = wb.filter(w => wa.has(w));
    if (shared.length >= 2) return true;
    if (shared.length === 1 && wa.size === 1 && wb.length === 1) return true;
  }
  return false;
}

function mergeSpotWithDataset(spot, entry){
  const mergedPhotos = spot.photos && spot.photos.length ? spot.photos : (entry.photos || []);
  const mergedPhoto = spot.photo || entry.photo || (mergedPhotos[0] || null);
  return {
    ...spot,
    rating: spot.rating != null ? spot.rating : entry.rating,
    reviews: spot.reviews || entry.reviews || '',
    fees: spot.fees != null ? spot.fees : entry.fees,
    address: spot.address || entry.address || '',
    description: spot.description || entry.description || '',
    festival: spot.festival || entry.festival || '',
    activities: (spot.activities && spot.activities.length) ? spot.activities : (entry.activities || []),
    photos: mergedPhotos,
    photo: mergedPhoto,
    photoSource: spot.photoSource || entry.photoSource,
  };
}

function buildCatalogue({ curated = [], dataset = [] } = {}){
  const spots = (Array.isArray(curated) ? curated : []).filter(hasPoint).map(leanSpot);
  const entries = (Array.isArray(dataset) ? dataset : []).filter(hasPoint).map(leanEntry);
  const rows = [];

  for (const e of entries){
    const matchIdx = spots.findIndex(s => samePlace(s, e));
    if (matchIdx >= 0){
      spots[matchIdx] = mergeSpotWithDataset(spots[matchIdx], e);
      continue;
    }
    if (rows.some(r => samePlace(r, e))) continue;
    rows.push(e);
  }
  return [...spots, ...rows];
}

/** The live union: curated + admin + approved community, then the dataset. */
async function fullCatalogue(){
  await Promise.all([
    adminSpots.ready().catch(() => {}),
    adminPhotos.ready().catch(() => {}),
  ]);
  const curated = await spotList.listSpots();
  return buildCatalogue({ curated, dataset: allEntries() });
}

function fileMtime(fn){
  try {
    const f = typeof fn === 'function' ? fn() : '';
    return f ? `${f}:${fs.statSync(f).mtimeMs}` : '';
  } catch { return ''; }
}

let searchIndexCache = { key: '', items: [] };
adminSpots.onChange(() => { searchIndexCache = { key: '', items: [] }; });
adminPhotos.onChange(() => { searchIndexCache = { key: '', items: [] }; });

function indexedCatalogue(){
  const key = `${datasetSig()}|${fileMtime(adminSpots._file)}|${fileMtime(adminPhotos._file)}`;
  if (searchIndexCache.key === key) return searchIndexCache.items;
  const places = buildCatalogue({ curated: adminSpots.listSpots(), dataset: allEntries() });
  const items = places.map(place => ({
    place,
    name: String(place.name || '').toLowerCase(),
    town: String(place.town || '').toLowerCase(),
    townCanon: canonicalTown(place.town),
    haystack: [
      place.categories && place.categories.join(' '),
      place.address,
      place.description,
      place.festival,
    ].filter(Boolean).join(' ').toLowerCase(),
  }));
  searchIndexCache = { key, items };
  return items;
}

/**
 * Fast synchronous in-memory search across both curated spots and dataset
 * entries (<5ms), with admin photos already attached.
 */
function searchCatalogue(query, proximity, limit = 10){
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const cap = Math.max(1, Number(limit) || 10);
  const here = parseProximity(proximity);
  const qTown = canonicalTown(q);
  const toks = tokens(q);
  const terms = toks.length ? toks : q.split(/\s+/).filter(w => w.length >= 2);
  const items = indexedCatalogue();
  const hits = [];

  for (const item of items){
    const { place, name, town, townCanon, haystack } = item;
    let score = 0;
    let matched = false;

    if (name === q){ score += 15; matched = true; }
    else if (name.startsWith(q)){ score += 10; matched = true; }
    else if (name.includes(q)){ score += 8; matched = true; }

    if (town && (town === q || (qTown && townCanon === qTown))){
      score += 5;
      matched = true;
    }

    for (const t of terms){
      if (name === t){ score += 9; matched = true; }
      else if (name.includes(t)){ score += 5; matched = true; }
      else if (town.includes(t)){ score += 3; matched = true; }
      else if (haystack.includes(t)){ score += 1.5; matched = true; }
    }

    if (!matched) continue;

    let distKm = Infinity;
    if (here && Number.isFinite(place.lat) && Number.isFinite(place.lng)){
      distKm = haversineKm(here.lng, here.lat, place.lng, place.lat);
      score += Math.max(0, 4 - distKm / 10);
    }
    if (Number.isFinite(place.rating)) score += place.rating / 5;

    hits.push({ place, score, distKm });
  }

  hits.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.distKm !== b.distKm) return a.distKm - b.distKm;
    return Number(b.place.rating || 0) - Number(a.place.rating || 0);
  });

  return hits.slice(0, cap).map(h => h.place);
}

module.exports = { buildCatalogue, fullCatalogue, leanSpot, leanEntry, searchCatalogue };