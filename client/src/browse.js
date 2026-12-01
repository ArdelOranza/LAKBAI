import { haversineKm } from './geo.js';
import { kindsOf } from './kinds.js';

// Category browse ("Dining in Bolinao", "Beaches in Bolinao") over the curated
// spots list. Cuisine facets are derived from the place name and categories,
// the same way server/spots.js derives categories (no invented tags).
const CUISINE = [
  ['Seafood', /seafood|grill|fish|inihaw|bagoong|bangus|oyster|talaba|sugpo|matutina/i],
  ['Cafés', /cafe|café|coffee|bakeshop|bakery|boissons/i],
  ['Filipino', /filipino|resto|restaurant|kainan|carinderia|lutong|puto|pasalubong|jech|tito|peping/i],
];
const BEACH_RADIUS = { Near: 3, 'Within 5km': 5, 'Within 10km': 10 };

export const ALL_TOWNS = 'All Pangasinan';

const TOWN_ALIASES = {
  'alaminos city': 'Alaminos',
  'dagupan city': 'Dagupan',
  'san carlos city': 'San Carlos',
  'urdaneta city': 'Urdaneta',
};

export function normalizeTown(town){
  const t = String(town || '').trim();
  if (!t) return '';
  return TOWN_ALIASES[t.toLowerCase()] || t;
}

// The browse screens read the same chips the map does (kinds.js). A category
// like "Beach & Coastal" or "Filipino & Seafood Family Dining" is a beach or a
// restaurant just as much as the curated "Beach"/"Food" labels are.
export function kindMatch(p, kind){
  const kinds = kindsOf(p);
  if (kind === 'beaches') return kinds.includes('beach');
  if (kind === 'dining') return kinds.includes('restaurant');
  return true;
}

export function cuisineTags(name, categories){
  const s = [name, ...(Array.isArray(categories) ? categories : [])].filter(Boolean).join(' ');
  return CUISINE.filter(([, re]) => re.test(s)).map(([tag]) => tag);
}

export function townsFor(spots, kind){
  const towns = (spots || []).filter(p => kindMatch(p, kind)).map(p => normalizeTown(p.town)).filter(Boolean);
  return [...new Set(towns)].sort();
}

export function nearestTown(spots, coords, kind){
  if (!coords) return townsFor(spots, kind)[0] || null;
  let best = null;
  for (const p of (spots || []).filter(x => kindMatch(x, kind))) {
    const town = normalizeTown(p.town);
    if (!town) continue;
    const km = haversineKm(coords.lng, coords.lat, p.lng, p.lat);
    if (km == null) continue;
    if (!best || km < best.km) best = { town, km };
  }
  return best ? best.town : (townsFor(spots, kind)[0] || null);
}

const byKm = (a, b) => {
  if (a.km == null && b.km == null) return 0;
  if (a.km == null) return 1;
  if (b.km == null) return -1;
  return a.km - b.km;
};

export function browseRows(spots, { kind = 'beaches', town, facet = 'All', coords } = {}){
  let rows = (spots || []).filter(p => kindMatch(p, kind));
  if (town && town !== ALL_TOWNS) {
    const want = normalizeTown(town);
    rows = rows.filter(p => normalizeTown(p.town) === want);
  }

  if (kind === 'dining' && facet !== 'All') {
    rows = facet === 'More'
      ? rows.filter(p => cuisineTags(p.name, p.categories).length === 0)
      : rows.filter(p => cuisineTags(p.name, p.categories).includes(facet));
  }

  const withKm = rows.map(p => ({
    ...p,
    km: coords ? haversineKm(coords.lng, coords.lat, p.lng, p.lat) : null,
  }));

  const radius = kind === 'beaches' ? BEACH_RADIUS[facet] : null;
  if (radius != null) return withKm.filter(p => p.km != null && p.km <= radius).sort(byKm);
  return withKm.sort(byKm);
}
