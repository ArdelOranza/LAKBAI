import { kindsOf, isTourismSpot } from './kinds.js';

const FOOD = /restaurant|restobar|food|caf[eé]|coffee|grill|dining|diner|\beat\b|eatery|kitchen|kainan|carinderia|bakery|bakeshop|milk tea|buffet|fast ?food|culinary|pizza|pasta|sushi|ramen|bbq|barbecue|(?:korean|japanese|italian|asian)\s+(?:food|dining|restaurant|grill|bbq|barbecue|cuisine|kitchen|eatery|bistro|buffet|noodles?)|cuisine/i;
const EVENT = /festival|event/i;
// Lodging: the words a resort/hotel/guesthouse actually carries. Kept apart
// from Food so "Beach Resort Restaurant" can answer both chips honestly.
export const HOTEL = /hotel|resort|\binns?\b|lodge|hostel|guesthouse|guest house|\bvillas?\b|suites?|apartment|condo|homestay|pension|staycation|\bstay\b/i;
export const MATCH = { Beaches:/beach|coast|island|\bcoves?\b|sandbar|shore|seaside/i, Hotels:HOTEL, Food:FOOD, Events:EVENT };
// The map's chips map 1:1 onto the shared normaliser (kinds.js).
const CHIP = { Hotels:'hotel', Restaurants:'restaurant', Beaches:'beach', Churches:'church' };

function placeHay(place){
  const p = place || {};
  return [
    ...(Array.isArray(p.categories) ? p.categories : []),
    ...(Array.isArray(p.tags) ? p.tags : []),
    p.name || '',
  ].join(' ');
}

/**
 * Does a place answer a map chip? The new chips (Hotels/Restaurants/Beaches/
 * Churches/Others) read the one normaliser, so the map and the browse screens
 * can never disagree. The legacy Food/Events labels keep their old behaviour
 * for callers that still use them (search results).
 */
export function matches(place, label){
  if (label === 'All') return true;
  if (label === 'Food' || label === 'Events'){
    const hay = placeHay(place);
    return label === 'Food' ? FOOD.test(hay) : Boolean(place?.festival) || EVENT.test(hay);
  }
  const kinds = kindsOf(place);
  if (label === 'Others') return kinds.length === 1 && kinds[0] === 'other';
  const want = CHIP[label];
  return want ? kinds.includes(want) : true;
}
/**
 * What the map's chips show. "All" is not "everything": it is the tourism
 * spots, so a restaurant pin never appears under All. A named chip keeps the
 * same honest per-category meaning as `matches`.
 */
export function mapMatches(place, label){
  if (label === 'All') return isTourismSpot(place);
  return matches(place, label);
}
export function filterPlaces(places, kind){
  const ps = places || [];
  if (kind === 'food') return ps.filter(p => FOOD.test(placeHay(p)));
  if (kind === 'events') return ps.filter(p => p?.festival || EVENT.test(placeHay(p)));
  if (kind === 'places') return ps.filter(p => !FOOD.test(placeHay(p)) && !(p?.festival || EVENT.test(placeHay(p))));
  return ps;
}
export function feeLabel(fees){
  const s = String(fees ?? '').trim();
  if (!s) return 'Free';
  if (/^free(?:\s+(?:entry|entrance|admission|of\s+charge))?$/i.test(s)) return 'Free';
  return s;
}