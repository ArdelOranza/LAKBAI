/**
 * The five map chips, one normaliser.
 *
 * Places arrive with four different category vocabularies: curated spots
 * ("Beach", "Food"), the imported dataset ("Specialty Cafés, Bakeries & Milk
 * Tea", "Religious & Pilgrimage Site"), community submissions ("Stay",
 * "Culture") and Mapbox discoveries ("natural"). The map and the browse screens
 * must read all of them the same way, or a restaurant can be a pin but not a
 * Dining row. `kindsOf` maps each place to the chips it honestly answers.
 *
 * A place may answer more than one chip: a beach resort is both a hotel and a
 * beach. A place that answers none is "other", which is what the Others chip
 * shows (it is never a copy of All).
 */
const HOTEL = /\b(?:hotels?|resorts?|inns?|lodges?|hostels?|guesthouses?|guest house|villas?|suites?|apartments?|condos?|homestays?|pensions?|staycations?|stay)\b/i;
const RESTAURANT = /restaurant|restobar|food|caf[eé]|coffee|grill|dining|diner|eatery|kitchen|kainan|carinderia|bakery|bakeshop|milk tea|buffet|fast ?food|culinary|pizza|pasta|sushi|ramen|bbq|barbecue|(?:korean|japanese|italian|asian)\s+(?:food|dining|restaurant|grill|bbq|barbecue|cuisine|kitchen|eatery|bistro|buffet|noodles?)|cuisine/i;
const BEACH = /\b(?:beach(?:es|front)?|coast(?:al)?|islands?|coves?|sandbar|shore(?:line)?|seaside)\b/i;
const EXPLICIT_BEACH_NAME = /\b(?:beach(?:es|front)?|sandbar|coves?|shore(?:line)?|seaside|baywalk|islands?)\b/i;
const NON_BEACH_NATURE = /\b(?:river|waterfalls?|falls|hilltop|hot ?springs?|springs?|ecopark|eco-?park|mountain|caves?)\b/i;
const CHURCH = /\b(?:church(?:es)?|parish|basilica|cathedral|chapel|shrine|religious)\b/i;
const PILGRIMAGE = /\bpilgrimage\b/i;

/** The canonical chip kinds a place belongs to; ['other'] when none match. */
export function kindsOf(place){
  const p = place || {};
  const name = String(p.name || '');
  const cats = Array.isArray(p.categories) ? p.categories : [];
  const tags = Array.isArray(p.tags) ? p.tags : [];
  const hay = [name, ...cats, ...tags].join(' ');

  const isChurch = CHURCH.test(hay) || (PILGRIMAGE.test(hay) && !/\b(?:national\s+park|marine\s+park|islands?)\b/i.test(hay));
  const isRestaurant = RESTAURANT.test(hay);
  const isHotel = HOTEL.test(hay);
  let isBeach = BEACH.test(hay);

  // Churches (e.g. coastal parishes, Pilgrimage Island statues) stay strictly
  // under Churches so they never leak into Beaches.
  if (isChurch) isBeach = false;

  // Restaurants and cafes (e.g. "Island Joe's Coffee", "Kabaleyan Cove
  // Restaurant", "Beachside Cafe") stay under Restaurants, never Beaches.
  if (isRestaurant) isBeach = false;

  // Inland nature spots (rivers, waterfalls, hilltops, ecoparks, hot springs,
  // caves) never count as Beaches unless their own name is a beach/island/cove.
  if (isBeach && NON_BEACH_NATURE.test(hay) && !EXPLICIT_BEACH_NAME.test(name)) {
    isBeach = false;
  }

  const out = [];
  if (isHotel) out.push('hotel');
  if (isRestaurant) out.push('restaurant');
  if (isBeach) out.push('beach');
  if (isChurch) out.push('church');
  return out.length ? out : ['other'];
}

/**
 * Is this a tourism spot — somewhere you visit? The map's "All" view means
 * attractions (beaches, churches, heritage, nature), not places to eat or
 * sleep. A beach resort still counts: it is a beach destination.
 */
export function isTourismSpot(place){
  return kindsOf(place).some(k => k === 'beach' || k === 'church' || k === 'other');
}

/** The primary chip label for a place, useful for badges. */
export function kindLabel(place){
  const k = kindsOf(place)[0];
  return k === 'other' ? 'Place' : k.charAt(0).toUpperCase() + k.slice(1);
}