require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const express = require('express');
const cors = require('cors');
const app = express();
// Render terminates TLS one hop in front of the container, so req.ip is the
// traveller's address (the rate limiter keys on it, not on the proxy's).
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Only the shipped front ends may call this API from a browser. A wildcard
// would let any page on the internet use the deployment (and its AI quota) as
// its backend; `ALLOWED_ORIGINS` overrides the defaults with a comma list.
const DEFAULT_ORIGINS = [
  process.env.APP_ORIGIN || 'https://lakbai-app.onrender.com',
  process.env.ADMIN_ORIGIN || 'https://lakbai-admin.onrender.com',
  'http://localhost:5199',
  'http://127.0.0.1:5199',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5174',
  'capacitor://localhost',
  'https://localhost',
];
const normOrigin = s => String(s || '').trim().replace(/\/+$/, '');
const rawOrigins = process.env.ALLOWED_ORIGINS
  ? [
      ...String(process.env.ALLOWED_ORIGINS).split(','),
      process.env.APP_ORIGIN,
      process.env.ADMIN_ORIGIN,
    ]
  : DEFAULT_ORIGINS;
const ALLOWED_ORIGINS = new Set(rawOrigins.map(normOrigin).filter(Boolean));
const ALLOW_ANY_ORIGIN = ALLOWED_ORIGINS.has('*');
app.use(cors({
  origin(origin, cb){
    // No Origin header: a native app, curl, or a same-origin GET. CORS does not
    // apply, so let it through.
    if (!origin || ALLOW_ANY_ORIGIN || ALLOWED_ORIGINS.has(normOrigin(origin))) return cb(null, true);
    return cb(Object.assign(new Error('Origin not allowed'), { status: 403 }));
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Admin-Token'],
  maxAge: 86400,
}));
// Bounded bodies: the chat endpoint caps messages at 500 chars, so a huge JSON
// body is only ever an attack or a bug. 16kb fits the admin photo lists too.
app.use(express.json({ limit: '16kb' }));

// A small in-memory limiter. Per-IP and per-process: enough to stop one client
// from draining the shared AI/Mapbox quota or brute-forcing the admin token.
// (Render's free tier runs a single instance; a fleet would need a shared store.)
function rateLimit({ windowMs, max, maxEntries = 5000 }){
  const hits = new Map();
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
  }, windowMs);
  sweep.unref();
  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip || 'unknown';
    let rec = hits.get(key);
    if (!rec || rec.resetAt <= now) rec = { count: 0, resetAt: now + windowMs };
    rec.count += 1;
    if (!hits.has(key) && hits.size >= maxEntries) {
      for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
      if (hits.size >= maxEntries) hits.delete(hits.keys().next().value);
    }
    hits.set(key, rec);
    if (rec.count > max){
      res.set('Retry-After', String(Math.max(1, Math.ceil((rec.resetAt - now) / 1000))));
      return res.status(429).json({ error: 'Too many requests. Please try again shortly.' });
    }
    next();
  };
}
// Model-backed routes: 30 messages a minute is far above normal use and well
// below what would exhaust the free provider quotas.
app.use(['/api/chat', '/api/recommend', '/api/plan', '/api/places'], rateLimit({ windowMs: 60_000, max: 30 }));
// Lightweight upstream-backed routes: still bounded per IP.
app.use(['/api/emergency', '/api/weather', '/api/search'], rateLimit({ windowMs: 60_000, max: 60 }));
// Never cache admin responses in browsers or CDNs so photo/spot edits show immediately.
app.use('/api/admin', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
// The admin token is the only credential on that surface: leave no room for
// online guessing.
app.use('/api/admin', rateLimit({ windowMs: 15 * 60_000, max: 60 }));

app.get('/api/health', (req, res) => res.json({ ok: true }));
// The API host is public, so opening it should identify the service instead of
// showing Express's default "Cannot GET /" to anyone who checks the deployment.
app.get('/', (req, res) => res.json({
  service: 'Lakbai API',
  ok: true,
  health: '/api/health',
  app: process.env.APP_ORIGIN || 'https://lakbai-app.onrender.com',
}));
const MESSAGE_MAX = 500;
function safeBody(req){
  return req.body && typeof req.body === 'object' ? req.body : {};
}
function boundedMessage(req){
  const body = safeBody(req);
  const m = String(body.message || '');
  if (!m.trim()) return '';
  return m.length > MESSAGE_MAX ? null : m;
}
function proximityKey(proximity){
  const parts = String(proximity || '').split(',').map(s => s.trim());
  if (parts.length !== 2 || !parts[0] || !parts[1]) return '';
  const lng = Number(parts[0]), lat = Number(parts[1]);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return '';
  return lng.toFixed(2) + ',' + lat.toFixed(2);
}
const { recommend } = require('./verify.js');
const { cached, clearCache, createCache } = require('./aiCache.js');
const {
  datasetInfo, localChat, localRecommend, allEntries,
  photoFields, normalizedName, canonicalTown,
} = require('./dataset.js');
const { groundedChat, groundedRecommend } = require('./grounded.js');
const { existingPhoto } = require('./photoHierarchy.js');
const { aiStatus, keyConfigured } = require('./aiStatus.js');
const { cooldownFor } = require('./aiBreaker.js');
const { haversineKm, parseProximity } = require('./location.js');
const adminStore = require('./adminSpots.js');
const adminPhotos = require('./adminPhotos.js');
const adminFestivals = require('./adminFestivals.js');
const placePhotoQueue = require('./placePhotoQueue.js');
const travellerAuth = require('./travellerAuth.js');
const AI_TTL_MS = Number(process.env.AI_TTL_MS) || 15 * 60000;
// LAKBAI_AI=off -> answer straight from the dataset with no model call at all.
const USE_AI = String(process.env.LAKBAI_AI || '').toLowerCase() !== 'off';
// When the model quota is out, stop retrying on every message: serve dataset
// answers for a few minutes instead of paying the backoff on each request.
// A provider that names its window (Groq: "try again in 42s") only arms the
// breaker for that long; everything else gets the full cooldown.
let aiDownUntil = 0;
const tripBreaker = (e) => {
  if (e && e.status === 422) return;
  aiDownUntil = Math.max(aiDownUntil, Date.now() + cooldownFor(e));
};
const aiUsable = () => USE_AI && keyConfigured() && Date.now() > aiDownUntil;

async function ensureAdminReady(){
  await Promise.all([
    adminPhotos.ready().catch(() => {}),
    adminStore.ready().catch(() => {}),
  ]);
}

app.get('/api/ready', (req, res) => {
  const ai = keyConfigured();
  const gemini = Boolean(process.env.GEMINI_API_KEY);
  const mapbox = Boolean(process.env.VITE_MAPBOX_TOKEN);
  if (!ai || !mapbox) return res.status(503).json({ ai, gemini, mapbox, error: 'Missing API key(s). Set an AI provider key and VITE_MAPBOX_TOKEN in root .env.' });
  res.json({ ai, gemini, mapbox });
});
const HOTLINES = [
  { name: 'Pangasinan PDRRMO', number: '(075) 542-6802' },
  { name: 'National Emergency', number: '911' }
];
app.get('/api/emergency', async (req, res) => {
  try {
    const proximity = req.query.proximity;
    // Partial results are fine: static hotlines always ship, and whichever
    // lookup succeeded is still useful. One flaky upstream must not drop them.
    const [hospitals, police] = await Promise.all([
      searchPlaces('hospital', proximity).catch(() => []),
      searchPlaces('police station', proximity).catch(() => []),
    ]);
    res.json({ hospitals: hospitals.slice(0, 5), police: police.slice(0, 5), hotlines: HOTLINES });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
// The app's chat dot reads this: is the model path usable right now? No model
// call and no cache, so a cold API answers instantly and a breaker that tripped
// after a failed message is reflected on the next check.
app.get('/api/ai-status', (req, res) => {
  res.json(aiStatus({ useAi: USE_AI, downUntil: aiDownUntil }));
});
app.post('/api/recommend', async (req, res) => {
  try {
    const body = safeBody(req);
    const message = boundedMessage(req);
    if (message === null) return res.status(400).json({ error: 'Message too long.' });
    if (!message) return res.status(400).json({ error: 'Message is required.' });
    await ensureAdminReady();
    const rawPrefs = Array.isArray(body.preferences) ? body.preferences
      : Array.isArray(body.prefs) ? body.prefs : [];
    const prefs = rawPrefs
      .filter(x => typeof x === 'string')
      .map(x => x.trim().slice(0, 40))
      .filter(Boolean)
      .slice(0, 10);
    const proximity = String(body.proximity || '');
    const proxKey = proximityKey(proximity);
    const info = datasetInfo();
    // The key carries the dataset signature so editing a data file (or switching
    // dataset<->AI modes) can't serve a stale answer from the previous world.
    const sig = info.ready ? info.sig : 'nodataset';
    const key = `r:${sig}:${message}|${proxKey}|${prefs.slice().sort().join(',')}`;
    // Installed dataset wins: the AI may only reference those verified rows. If
    // it is unavailable, answer straight from the dataset - and do not cache
    // that fallback, so a transient model hiccup is not served for 15 minutes.
    if (info.ready) {
      if (aiUsable()) {
        let payload = null;
        try {
          payload = await cached(
            key,
            AI_TTL_MS,
            async () => {
              const rec = await groundedRecommend(message, proximity, prefs);
              try { return await enrichRecommend(rec); }
              catch { return rec; }
            },
            { onStale: tripBreaker, onError: tripBreaker },
          );
        } catch (e) {
          console.warn('grounded recommend failed:', e.message);
        }
        if (payload) return res.json(payload);
      }
      return res.json(await enrichRecommend(await localRecommend(message, proximity, prefs)));
    }
    if (!aiUsable()) return res.status(503).json({ error: 'AI unavailable' });
    res.json(await cached(
      key,
      AI_TTL_MS,
      async () => {
        const rec = await recommend(message, proximity, prefs);
        try { return await enrichRecommend(rec); }
        catch { return rec; }
      },
      { onStale: tripBreaker, onError: tripBreaker },
    ));
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
const { chatRecommend } = require('./agent.js');
const { commuteVersion, isCommuteQuestion, isFareQuestion, fareFacts, fareAnswer, outOfScopeNote } = require('./commute.js');
const { terminalsVersion, isTerminalQuestion, terminalFacts, terminalAnswer } = require('./terminals.js');
const { sanitizeChatContext, profileHash } = require('./chatContext.js');
app.post('/api/chat', async (req, res) => {
  try {
    const body = safeBody(req);
    const message = boundedMessage(req);
    if (message === null) return res.status(400).json({ error: 'Message too long.' });
    if (!message) return res.status(400).json({ error: 'Message is required.' });
    await ensureAdminReady();
    const proximity = String(body.proximity || '');
    // Who they are and what they like: bounded, one line, never trusted as
    // instructions. An old client sends none, and behaves exactly as before.
    const context = sanitizeChatContext(body.context);
    const hasFix = body.hasFix !== false;
    const proxKey = proximityKey(proximity);
    const info = datasetInfo();
    const sig = info.ready ? info.sig : 'nodataset';
    // The LTFRB file's version rides in the key: a fare update can never be
    // shadowed by an answer cached against yesterday's matrix. The terminal
    // directory version does the same for terminal answers. The profile
    // fingerprint rides along too, so Ana's itinerary is never served to Ben.
    const key = `d:${sig}:${commuteVersion()}:${terminalsVersion()}:${message}|${proxKey}|${profileHash(context, hasFix)}`;
    if (info.ready) {
      if (aiUsable()) {
        try {
          return res.json(await cached(
            key,
            AI_TTL_MS,
            () => groundedChat(message, proximity, { profile: context, hasFix }),
            { onStale: tripBreaker, onError: tripBreaker },
          ));
        } catch (e) {
          console.warn('grounded chat failed:', e.message);
        }
      }
      // A fare question does not need a model: the answer is in the LTFRB file,
      // so an AI outage must not turn "how much is the bus" into "I don't know".
      // Terminal questions read the committed directory the same way, with a
      // straight-line distance when a fix exists; an explicit fare still wins.
      if (isTerminalQuestion(message) && !isFareQuestion(message)) {
        const facts = terminalFacts(message, hasFix ? proximity : '');
        if (facts) {
          return res.json({
            intent: 'commute',
            answer: terminalAnswer(facts),
            candidates: [], spotlight: null, sources: [], source: 'terminals',
          });
        }
      }
      if (isCommuteQuestion(message)) {
        const facts = fareFacts(message);
        return res.json({
          intent: 'commute',
          answer: facts ? fareAnswer(facts) : outOfScopeNote(message),
          candidates: [], spotlight: null, sources: [], source: 'ltfrb',
        });
      }
      return res.json(await localChat(message, hasFix ? proximity : ''));
    }
    if (!aiUsable()) return res.status(503).json({ error: 'AI unavailable' });
    res.json(await cached(key, AI_TTL_MS, () => chatRecommend(message), { onStale: tripBreaker, onError: tripBreaker }));
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
const { planDay } = require('./plan.js');
app.post('/api/plan', async (req, res) => {
  try {
    const body = safeBody(req);
    const message = String(body.message || '');
    if (message.length > MESSAGE_MAX) return res.status(400).json({ error: 'Message too long.' });
    const proximity = String(body.proximity || '');
    const proxKey = proximityKey(proximity);
    const hasH = body.hours !== undefined && body.hours !== null && body.hours !== '';
    const hasS = body.startHour !== undefined && body.startHour !== null && body.startHour !== '';
    const rawH = hasH ? Number(body.hours) : 4;
    const rawS = hasS ? Number(body.startHour) : 9;
    const h = Number.isFinite(rawH) ? Math.min(16, Math.max(1, Math.round(rawH))) : 4;
    const s = Number.isFinite(rawS) ? Math.min(23, Math.max(0, Math.round(rawS))) : 9;
    const info = datasetInfo();
    const sig = info.ready ? info.sig : 'nodataset';
    // The radius depends on the fix, so two travelers must never share a
    // cached plan even when they ask the same question.
    const key = `p:${sig}:${message}|${h}|${s}|${proxKey}`;
    // The plan path has no local fallback, so the breaker/off-switch must
    // apply here too - honest 503 beats burning quota during an outage.
    if (!aiUsable()) return res.status(503).json({ error: 'AI unavailable' });
    res.json(await cached(
      key,
      AI_TTL_MS,
      () => planDay(message, h, s, { proximity }),
      {
        onStale: tripBreaker,
        onError: tripBreaker,
        shouldCache: v => Boolean(v && Array.isArray(v.schedule) && v.schedule.length > 0),
      },
    ));
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
const { searchPlaces } = require('./places.js');
const { SPOTS } = require('./spots.js');
const spotList = require('./spotList.js');
const { fullCatalogue } = require('./catalogue.js');
const community = require('./communityPlaces.js');
const { findPhoto, photoHint } = require('./photos.js');

// --- real-photo hierarchy: 1 JSON -> 2 Wikimedia -> 3 Mapbox (client fallback)
// JSON = curated dataset / admin-verified URL (wins). Wikimedia = real photo
// found via commons search (secondary). Mapbox = static map (client-only last resort).
const photoCache = require('./photoCache.js').createPhotoCache();
async function enrichWithPhoto(place){
  // Hierarchy 1: any photo the place already carries wins - curated, admin or
  // the committed Wikimedia map - and every photo in the list is preserved.
  const existing = existingPhoto(place);
  if (existing) return { ...place, ...existing };
  // Hierarchy 2: Wikimedia real photo. A curated row knows its hint; a dataset
  // row without one has the town parsed out of its address. Lookups go through
  // the on-disk cache, so a restart or a second traveller never re-queries
  // Commons for a place already answered.
  const hint = photoHint(place);
  try {
    const found = await findPhoto(place.name || '', hint, { cache: photoCache });
    return found
      ? { ...place, photo: found.src, photos: [found.src], photoSource: 'wikimedia' }
      : { ...place, photo: null, photos: [], photoSource: 'mapbox' };
  } catch { return { ...place, photo: null, photos: [], photoSource: 'mapbox' }; }
}
async function enrichPlaces(places){
  if (!places || !places.length) return places;
  // cap concurrency: all at once is 8, which is fine for this endpoint
  return Promise.all(places.map(enrichWithPhoto));
}
/**
 * Recommendation payloads get the same photo hierarchy as /api/places: a place
 * that carries a real photo keeps it, and one that carries none is looked up on
 * Wikimedia Commons before the app falls back to a static map.
 */
async function enrichRecommend(payload){
  if (!payload || !Array.isArray(payload.places) || !payload.places.length) return payload;
  return { ...payload, places: await enrichPlaces(payload.places) };
}

// --- fast in-memory search helpers (no LLM, no Wikimedia network lookups) ---
function searchNorm(s){
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function finiteCoord(v){
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function ratingNum(v){
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n <= 5 ? n : null;
}
function searchKey(p){
  return `${normalizedName(p && p.name)}|${canonicalTown(p && p.town)}`;
}
function shapeSpotForSearch(s){
  const photos = Array.isArray(s.photos)
    ? s.photos.filter(u => typeof u === 'string' && u.trim()).map(u => u.trim())
    : (typeof s.photo === 'string' && s.photo.trim() ? [s.photo.trim()] : []);
  return {
    id: s.id,
    name: s.name || '',
    town: s.town || '',
    lng: finiteCoord(s.lng),
    lat: finiteCoord(s.lat),
    categories: Array.isArray(s.categories) ? s.categories.slice() : [],
    rating: ratingNum(s.rating),
    fees: s.fees != null ? s.fees : (s.price != null ? s.price : null),
    address: s.address || '',
    description: s.blurb || s.description || '',
    festival: s.festival || '',
    photos,
    photo: photos[0] || null,
    photoSource: s.photoSource || (photos.length ? 'json' : null),
    sourceKind: s.community ? 'community' : 'spot',
  };
}
function shapeEntryForSearch(e){
  return {
    id: e.id,
    name: e.name || '',
    town: e.town || '',
    lng: finiteCoord(e.lng),
    lat: finiteCoord(e.lat),
    categories: Array.isArray(e.categories) ? e.categories.slice() : [],
    rating: ratingNum(e.rating),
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
function buildSearchPool(curatedSpots, datasetEntries){
  const pool = [];
  const seenIds = new Map();
  const seenKeys = new Map();

  for (const raw of (Array.isArray(curatedSpots) ? curatedSpots : [])){
    if (!raw || !raw.name) continue;
    const item = shapeSpotForSearch(raw);
    const key = searchKey(item);
    if ((item.id && seenIds.has(item.id)) || (key !== '|' && seenKeys.has(key))) continue;
    pool.push(item);
    if (item.id) seenIds.set(item.id, item);
    if (key !== '|') seenKeys.set(key, item);
  }

  for (const raw of (Array.isArray(datasetEntries) ? datasetEntries : [])){
    if (!raw || !raw.name) continue;
    const item = shapeEntryForSearch(raw);
    const key = searchKey(item);
    const dup = (item.id && seenIds.get(item.id)) || (key !== '|' && seenKeys.get(key));
    if (dup){
      // Curated/admin photos win; only backfill from dataset if curated spot has none.
      if ((!dup.photos || !dup.photos.length) && item.photos && item.photos.length){
        dup.photos = item.photos;
        dup.photo = item.photo;
        dup.photoSource = item.photoSource;
      }
      continue;
    }
    pool.push(item);
    if (item.id) seenIds.set(item.id, item);
    if (key !== '|') seenKeys.set(key, item);
  }

  return pool;
}
function scoreSearchCandidate(place, qNorm, qTokens, here){
  const nameN = searchNorm(place.name);
  const townN = searchNorm(place.town);
  const addrN = searchNorm(place.address);
  const catsN = searchNorm((place.categories || []).join(' '));
  const descN = searchNorm(place.description);
  const festN = searchNorm(place.festival);

  let km = Infinity;
  if (here && Number.isFinite(place.lng) && Number.isFinite(place.lat)){
    km = haversineKm(here.lng, here.lat, place.lng, place.lat);
  }

  if (!qNorm){
    let base = 0;
    if (place.sourceKind !== 'dataset') base += 5;
    if (place.photo) base += 3;
    if (place.rating) base += place.rating;
    if (Number.isFinite(km)) base += Math.max(0, 30 - km * 0.5);
    return { match: true, score: base, km };
  }

  let score = 0;
  if (nameN === qNorm) score += 120;
  else if (nameN.startsWith(qNorm)) score += 90;
  else if (nameN.includes(qNorm)) score += 65;

  if (townN === qNorm) score += 55;
  else if (townN && townN.startsWith(qNorm)) score += 45;
  else if (townN && townN.includes(qNorm)) score += 35;

  if (festN && festN.includes(qNorm)) score += 30;
  if (catsN && catsN.includes(qNorm)) score += 25;
  if (addrN && addrN.includes(qNorm)) score += 20;
  if (descN && descN.includes(qNorm)) score += 15;

  let matchedTokens = 0;
  for (const t of qTokens){
    let hit = false;
    if (nameN.startsWith(t) || nameN.includes(' ' + t)) { score += 18; hit = true; }
    else if (nameN.includes(t)) { score += 12; hit = true; }
    if (townN && townN.includes(t)) { score += 14; hit = true; }
    if (catsN && catsN.includes(t)) { score += 10; hit = true; }
    if (festN && festN.includes(t)) { score += 10; hit = true; }
    if (addrN && addrN.includes(t)) { score += 6; hit = true; }
    if (descN && descN.includes(t)) { score += 4; hit = true; }
    if (hit) matchedTokens += 1;
  }

  if (score === 0 || matchedTokens === 0) return { match: false, score: 0, km };
  if (qTokens.length > 1 && matchedTokens === qTokens.length) score += 30;

  if (Number.isFinite(km)) score += Math.max(0, 15 - km * 0.25);
  if (place.sourceKind !== 'dataset') score += 3;
  if (place.photo) score += 2;
  if (place.rating) score += place.rating * 0.5;

  return { match: true, score, km };
}

app.get('/api/search', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    await ensureAdminReady();
    const q = String(req.query.q || '').trim().slice(0, 120);
    const qNorm = searchNorm(q);
    const qTokens = qNorm ? qNorm.split(' ').filter(Boolean) : [];
    const here = parseProximity(req.query.proximity);
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(100, Math.floor(rawLimit)) : 24;

    const [curated, dataset] = await Promise.all([
      spotList.listSpots(),
      Promise.resolve(allEntries()),
    ]);
    const pool = buildSearchPool(curated, dataset);

    const ranked = [];
    for (const place of pool){
      const result = scoreSearchCandidate(place, qNorm, qTokens, here);
      if (result.match) ranked.push({ place, score: result.score, km: result.km });
    }
    ranked.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.km !== b.km) return a.km - b.km;
      return String(a.place.name || '').localeCompare(String(b.place.name || ''));
    });

    res.json({ places: ranked.slice(0, limit).map(r => r.place) });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

app.get('/api/spots', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    // Curated spots plus every community place an admin approved. A broken
    // submissions backend degrades to the curated list, it never empties the map.
    res.json({ spots: await spotList.listSpots() });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
// The one catalogue the map and the browse screens both read: curated + admin +
// approved community spots, then every dataset row with a real coordinate.
app.get('/api/catalogue', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try { res.json({ places: await fullCatalogue() }); }
  catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
app.get('/api/places', async (req, res) => {
  try {
    const places = await searchPlaces(req.query.q || '', req.query.proximity);
    // photos=0 skips the (slower) Wikimedia enrichment for emergency lookups
    const withPhotos = req.query.photos === '0' ? places : await enrichPlaces(places);
    res.json({ places: withPhotos });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// The festival list the app reads: curated base + admin additions/edits, minus
// deletions. Public because every traveller sees it; admin changes appear on the
// next app fetch.
app.get('/api/festivals', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    await adminFestivals.ready();
    res.json({ festivals: adminFestivals.listFestivals() });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// --- separate admin API (see admin/ app). Token-guarded, token lives in ADMIN_TOKEN.
app.get('/api/admin/spots', adminStore.requireAdmin, async (req, res) => {
  try { await adminStore.ready(); res.json({ spots: adminStore.listSpots() }); }
  catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
app.post('/api/admin/spots', adminStore.requireAdmin, async (req, res) => {
  try {
    const spot = await adminStore.createSpot(req.body || {});
    clearCache();
    res.status(201).json({ spot });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
app.put('/api/admin/spots/:id', adminStore.requireAdmin, async (req, res) => {
  try {
    const spot = await adminStore.updateSpot(req.params.id, req.body || {});
    clearCache();
    res.json({ spot });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
app.delete('/api/admin/spots/:id', adminStore.requireAdmin, async (req, res) => {
  try {
    const result = await adminStore.deleteSpot(req.params.id);
    clearCache();
    res.json(result);
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// --- festivals: the curated base is read-only in code; admin edits, adds and
// deletions are an overlay persisted like the spots document.
app.get('/api/admin/festivals', adminStore.requireAdmin, async (req, res) => {
  try { await adminFestivals.ready(); res.json({ festivals: adminFestivals.listFestivals() }); }
  catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
app.post('/api/admin/festivals', adminStore.requireAdmin, async (req, res) => {
  try {
    const festival = await adminFestivals.createFestival(req.body || {});
    res.status(201).json({ festival });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
app.put('/api/admin/festivals/:id', adminStore.requireAdmin, async (req, res) => {
  try {
    const festival = await adminFestivals.updateFestival(req.params.id, req.body || {});
    res.json({ festival });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
app.delete('/api/admin/festivals/:id', adminStore.requireAdmin, async (req, res) => {
  try { res.json(await adminFestivals.deleteFestival(req.params.id)); }
  catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// --- dataset place photos: the committed dataset stays read-only, photos live in
// the admin overlay and are layered on by dataset.js at read time.
function restaurantRows(kind){
  const filterKind = kind && kind !== 'all' ? String(kind) : null;
  return allEntries()
    .filter(e => !filterKind || e.kind === filterKind)
    .map(e => ({
      id: e.id, name: e.name, kind: e.kind, town: e.town, address: e.address,
      categories: e.categories, rating: e.rating, reviews: e.reviews, photos: e.photos,
    }));
}
app.get('/api/admin/places', adminStore.requireAdmin, async (req, res) => {
  try {
    await adminPhotos.ready();
    res.json({ places: restaurantRows(req.query.kind) });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
app.put('/api/admin/places/:id/photos', adminStore.requireAdmin, async (req, res) => {
  try {
    const id = String(req.params.id);
    const exists = allEntries().some(e => e.id === id);
    if (!exists) return res.status(404).json({ error: 'Place not found: ' + id });
    const place = await adminPhotos.setPhotos(id, (req.body || {}).photos);
    clearCache();
    res.json({ place });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
app.delete('/api/admin/places/:id', adminStore.requireAdmin, async (req, res) => {
  try {
    const id = String(req.params.id);
    await adminPhotos.ready();
    const exists = allEntries().some(e => e.id === id);
    if (!exists) return res.status(404).json({ error: 'Place not found: ' + id });
    const result = await adminPhotos.deletePlace(id);
    clearCache();
    res.json(result);
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
app.post('/api/admin/photos/find', adminStore.requireAdmin, async (req, res) => {
  try {
    const { name = '', town = '', lng, lat } = req.body || {};
    if (!String(name).trim()) return res.status(400).json({ error: 'name is required' });
    const found = await findPhoto(String(name), String(town));
    if (!found) return res.status(404).json({ error: 'No real photo found for this place yet - add a photo URL manually.' });
    res.json({ photo: found });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// --- community place submissions: a traveller pins a missing place, an admin
// reviews it here, and only an approval makes it a pin on the map. All four are
// token-guarded; a Supabase that is not configured answers 503 with a short
// message rather than a stack (communityPlaces.requireConfig).
app.get('/api/admin/submissions', adminStore.requireAdmin, async (req, res) => {
  try {
    const status = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : 'pending';
    res.json({ submissions: await community.listQueue(status) });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
app.post('/api/admin/submissions/:id/approve', adminStore.requireAdmin, async (req, res) => {
  try {
    const submission = await community.approve(String(req.params.id));
    clearCache();
    res.json({ submission });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
app.post('/api/admin/submissions/:id/reject', adminStore.requireAdmin, async (req, res) => {
  try { res.json({ submission: await community.reject(String(req.params.id), (req.body || {}).note) }); }
  catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
app.get('/api/admin/submissions/:id/photo', adminStore.requireAdmin, async (req, res) => {
  try { res.json({ url: await community.photoUrl(String(req.params.id)) }); }
  catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// --- traveller photos for places that have none: signed-in travellers upload
// into their own private Storage folder, the API records a pending row, and an
// admin approves it here. No new Postgres table (see placePhotoQueue.js).
app.post('/api/place-photos', travellerAuth.requireTraveller, async (req, res) => {
  try {
    const body = req.body || {};
    const submission = await placePhotoQueue.submit({
      placeId: body.placeId,
      placeName: body.placeName,
      town: body.town,
      paths: body.paths,
      userId: req.user.id,
    });
    res.status(201).json({ submission });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
app.get('/api/place-photos/mine', travellerAuth.requireTraveller, async (req, res) => {
  try {
    const placeId = String(req.query.placeId || '').trim();
    if (!placeId) return res.status(400).json({ error: 'placeId is required' });
    res.json({ submission: await placePhotoQueue.mine(req.user.id, placeId) });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
app.get('/api/admin/place-photos', adminStore.requireAdmin, async (req, res) => {
  try {
    const status = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : 'pending';
    res.json({ submissions: await placePhotoQueue.listQueue(status) });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
app.post('/api/admin/place-photos/:id/approve', adminStore.requireAdmin, async (req, res) => {
  try {
    const submission = await placePhotoQueue.approve(String(req.params.id));
    clearCache();
    res.json({ submission });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
app.post('/api/admin/place-photos/:id/reject', adminStore.requireAdmin, async (req, res) => {
  try {
    res.json({ submission: await placePhotoQueue.reject(String(req.params.id), (req.body || {}).note) });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
app.get('/api/admin/place-photos/:id/photo', adminStore.requireAdmin, async (req, res) => {
  try {
    const index = Number(req.query.i);
    res.json({ url: await placePhotoQueue.photoUrl(String(req.params.id), Number.isInteger(index) && index >= 0 ? index : 0) });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
const { getWeather } = require('./weather.js');
const weatherCache = createCache(200);
app.get('/api/weather', async (req, res) => {
  try {
    const lng = Number(req.query.lng), lat = Number(req.query.lat);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return res.status(400).json({ error: 'lng and lat are required numbers.' });
    res.json(await weatherCache.cached(`wx:${lat.toFixed(3)},${lng.toFixed(3)}`, 10 * 60000, () => getWeather(lng, lat)));
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
// Rejected CORS origins arrive here as an error from the middleware. Answer
// with the status that error carries (403) instead of Express's default 500.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err && err.status ? err.status : 500;
  res.status(status).json({ error: status === 403 ? 'Origin not allowed.' : 'Request failed.' });
});

const PORT = process.env.PORT || 3001;
if (require.main === module){
  // Bind port immediately so health checks pass during cold starts; routes await
  // readiness individually while warm-up runs in the background.
  const warm = [adminStore.ready(), adminPhotos.ready(), photoCache.ready()];
  Promise.allSettled(warm).then(results => {
    const failed = results.filter(r => r.status === 'rejected');
    if (failed.length) console.warn('Admin store warm-up failed:', failed.map(r => r.reason && r.reason.message).join('; '));
  });
  const server = app.listen(PORT, () => console.log('Lakbai server on ' + PORT));
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
}
module.exports = app;
