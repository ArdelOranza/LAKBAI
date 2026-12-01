#!/usr/bin/env node
/**
 * Smart bulk photo fetcher for LakbAI spots and dataset places.
 * Zero external dependencies: loads .env natively (no dotenv required).
 *
 * Waterfall per place:
 *   1. Google Places API (New)  (GOOGLE_PLACES_API_KEY or GOOGLE_MAPS_API_KEY)
 *      Best hit rate for Pangasinan restaurants, cafes, resorts, and local spots.
 *   2. Wikimedia Commons        (free, no key needed; via server/photos.js)
 *   3. English Wikipedia        (free, no key needed; pageimages thumbnail lookup)
 *   4. Google Custom Search     (GOOGLE_CSE_API_KEY + GOOGLE_CSE_ID)
 *
 * Usage:
 *   node scripts/bulk-fetch-photos.mjs --dry-run --limit=20
 *   node scripts/bulk-fetch-photos.mjs --supabase --mirror-supabase
 *   node scripts/bulk-fetch-photos.mjs --kind=spots --max-photos=2
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, '..');

/** Load .env files natively without requiring dotenv in root node_modules. */
function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return false;
  const raw = fs.readFileSync(filePath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined || process.env[key] === '') {
      process.env[key] = val;
    }
  }
  return true;
}

loadEnvFile(path.join(rootDir, '.env'));
loadEnvFile(path.join(rootDir, 'server', '.env'));

const args = process.argv.slice(2);
const flag = name => args.includes(`--${name}`);
const opt = (name, fallback = '') => {
  const hit = args.find(a => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};

if (flag('supabase')) process.env.LAKBAI_STORE = 'supabase';
const DRY_RUN = flag('dry-run');
const MIRROR_SUPABASE = flag('mirror-supabase');
const VERBOSE = flag('verbose');
const NO_CACHE = flag('no-cache');
const REFRESH = flag('refresh');
const BULK_CACHE_FILE = path.join(rootDir, 'server', 'data', 'bulk-photo-cache.json');
const HIT_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 14 * 24 * 60 * 60 * 1000;

function readBulkCache() {
  if (NO_CACHE) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(BULK_CACHE_FILE, 'utf8'));
    return raw && raw.entries && typeof raw.entries === 'object' ? raw.entries : {};
  } catch {
    return {};
  }
}

function writeBulkCache(entries) {
  if (NO_CACHE) return;
  fs.mkdirSync(path.dirname(BULK_CACHE_FILE), { recursive: true });
  const tmp = `${BULK_CACHE_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries }, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, BULK_CACHE_FILE);
}
const KIND = opt('kind', 'all').toLowerCase();
const LIMIT = Number(opt('limit', '0')) || Infinity;
const MAX_PHOTOS = Math.min(5, Math.max(1, Number(opt('max-photos', '1')) || 1));
const DELAY_MS = Number(opt('delay', '450')) || 450;
const MIN_IMAGE_BYTES = 10 * 1024;
const USER_AGENT = 'Lakbai/1.0 (Pangasinan travel app; https://lakbai-app.onrender.com)';

const adminSpots = require('../server/adminSpots.js');
const adminPhotos = require('../server/adminPhotos.js');
const dataset = require('../server/dataset.js');
const { findCommonsPhoto } = require('../server/photos.js');
const { createPhotoCache } = require('../server/photoCache.js');
const { trustedPhotoUrl } = require('../server/photoHierarchy.js');

const PLACES_KEY = process.env.GOOGLE_PLACES_API_KEY || process.env.GOOGLE_MAPS_API_KEY || '';
const CSE_KEY = process.env.GOOGLE_CSE_API_KEY || process.env.GOOGLE_API_KEY || '';
const CSE_ID = process.env.GOOGLE_CSE_ID || '';
const SUPABASE_URL = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_SERVICE_KEY = String(process.env.SUPABASE_SERVICE_KEY || '').trim();
const PUBLIC_BUCKET = 'place-photos';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const isHttp = u => /^https?:\/\/\S+$/i.test(String(u || ''));
const BLOCKED_HOSTS = /facebook\.com|fbcdn\.net|instagram\.com|cdninstagram\.com|tiktok\.com|scribd|pinterest\./i;
const TRUSTED_DIRECT_HOSTS = /upload\.wikimedia\.org|lh3\.googleusercontent\.com|places\.googleapis\.com/i;
const MIME_TO_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

const providerErrors = new Set();
function warnOnce(provider, msg) {
  if (providerErrors.has(provider) && !VERBOSE) return;
  providerErrors.add(provider);
  console.warn(`warn  [${provider}] ${msg}`);
}

/** Verify an external URL returns a real image, downloading bytes when mirroring. */
async function verifyImage(url, needBytes = false) {
  if (!isHttp(url) || BLOCKED_HOSTS.test(url)) return null;
  if (!needBytes && TRUSTED_DIRECT_HOSTS.test(url)) {
    return { url, contentType: 'image/jpeg', bytes: null };
  }
  try {
    const r = await fetch(url, {
      method: needBytes ? 'GET' : 'HEAD',
      redirect: 'follow',
      signal: AbortSignal.timeout(10000),
      headers: { 'User-Agent': USER_AGENT, Accept: 'image/*,*/*;q=0.8' },
    });
    if (!r.ok) {
      if (!needBytes && (r.status === 403 || r.status === 405)) {
        return verifyImage(url, true);
      }
      return null;
    }
    const ct = String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!ct.startsWith('image/') || ct === 'image/svg+xml' || ct === 'image/gif') return null;
    if (needBytes) {
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length < MIN_IMAGE_BYTES) return null;
      return { url: r.url || url, contentType: ct, bytes: buf };
    }
    const len = Number(r.headers.get('content-length') || 0);
    if (len > 0 && len < MIN_IMAGE_BYTES) return null;
    return { url: r.url || url, contentType: ct, bytes: null };
  } catch {
    return null;
  }
}

async function uploadToSupabase(placeId, index, img) {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
    throw new Error('--mirror-supabase requires SUPABASE_URL and SUPABASE_SERVICE_KEY in .env');
  }
  const safeId = String(placeId).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 64);
  const ext = MIME_TO_EXT[img.contentType] || 'jpg';
  const objectPath = `admin-auto/${safeId}-${index + 1}.${ext}`;
  const uploadUrl = `${SUPABASE_URL}/storage/v1/object/${PUBLIC_BUCKET}/${objectPath}`;
  const r = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Content-Type': img.contentType,
      'x-upsert': 'true',
    },
    body: img.bytes,
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) {
    const body = await r.text().catch(() => '');
    throw new Error(`Supabase upload failed (HTTP ${r.status}): ${body.slice(0, 140)}`);
  }
  return `${SUPABASE_URL}/storage/v1/object/public/${PUBLIC_BUCKET}/${objectPath}`;
}

async function fetchGooglePlacesPhotos(name, town, lat, lng, maxCount) {
  if (!PLACES_KEY) return [];
  const body = {
    textQuery: `${name} ${town} Pangasinan Philippines`.trim(),
    maxResultCount: 1,
  };
  if (Number.isFinite(lat) && Number.isFinite(lng)) {
    body.locationBias = { circle: { center: { latitude: lat, longitude: lng }, radius: 2000.0 } };
  }
  const r = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': PLACES_KEY,
      'X-Goog-FieldMask': 'places.displayName,places.photos',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) {
    const errText = await r.text().catch(() => '');
    warnOnce('google-places', `HTTP ${r.status}: ${errText.slice(0, 180)}`);
    return [];
  }
  const data = await r.json();
  const photos = (data?.places?.[0]?.photos || []).slice(0, maxCount);
  const urls = [];
  for (const p of photos) {
    if (!p?.name) continue;
    const mediaUrl = `https://places.googleapis.com/v1/${p.name}/media?maxWidthPx=960&skipHttpRedirect=true&key=${encodeURIComponent(PLACES_KEY)}`;
    const m = await fetch(mediaUrl, { signal: AbortSignal.timeout(8000) });
    if (!m.ok) {
      const errText = await m.text().catch(() => '');
      warnOnce('google-places-media', `HTTP ${m.status}: ${errText.slice(0, 160)}`);
      continue;
    }
    const media = await m.json();
    const uri = media?.photoUri;
    if (isHttp(uri) && trustedPhotoUrl(uri, name)) urls.push({ url: uri, source: 'google-places' });
  }
  return urls;
}

/** Free fallback: English Wikipedia pageimages search for Pangasinan landmarks. */
async function fetchWikipediaPhoto(name, town) {
  const q = `${name} ${town} Pangasinan`.trim();
  const url = 'https://en.wikipedia.org/w/api.php?' + new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrsearch: q,
    gsrlimit: '3',
    prop: 'pageimages|extracts',
    exintro: '1',
    explaintext: '1',
    exchars: '220',
    piprop: 'thumbnail',
    pithumbsize: '960',
    format: 'json',
    origin: '*',
  });
  const r = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) {
    warnOnce('wikipedia', `HTTP ${r.status}`);
    return null;
  }
  const data = await r.json();
  const pages = Object.values(data?.query?.pages || {}).sort((a, b) => (a.index || 99) - (b.index || 99));
  const nameLower = String(name || '').toLowerCase();
  const townLower = String(town || '').toLowerCase().replace(/\s+city$/, '');
  for (const p of pages) {
    const src = p?.thumbnail?.source;
    if (!src || !isHttp(src)) continue;
    if (/\.svg|\.gif|flag_of|seal_of|locator|map/i.test(src)) continue;
    const hay = `${p.title || ''} ${p.extract || ''}`.toLowerCase();
    if (!hay.includes('pangasinan') && (!townLower || !hay.includes(townLower))) continue;
    const titleWords = nameLower.split(/[^a-z0-9]+/).filter(w => w.length > 3);
    if (titleWords.length && !titleWords.some(w => hay.includes(w))) continue;
    if (!trustedPhotoUrl(src, name)) continue;
    return { url: src, source: 'wikipedia' };
  }
  return null;
}

async function fetchGoogleCsePhotos(name, town, maxCount) {
  if (!CSE_KEY || !CSE_ID) return [];
  const q = `${name} ${town} Pangasinan`.trim();
  const url = `https://www.googleapis.com/customsearch/v1?key=${encodeURIComponent(CSE_KEY)}&cx=${encodeURIComponent(CSE_ID)}&q=${encodeURIComponent(q)}&searchType=image&num=6&imgSize=large&safe=active`;
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) {
    const errText = await r.text().catch(() => '');
    warnOnce('google-cse', `HTTP ${r.status}: ${errText.slice(0, 180)}`);
    return [];
  }
  const data = await r.json();
  const out = [];
  for (const item of data?.items || []) {
    const link = item?.link;
    if (!isHttp(link) || BLOCKED_HOSTS.test(link)) continue;
    if (!trustedPhotoUrl(link, name)) continue;
    out.push({ url: link, source: 'google-cse' });
    if (out.length >= maxCount) break;
  }
  return out;
}

async function lookupPhotos(place, cache) {
  const candidates = [];

  // 1. Google Places API (New)
  try {
    candidates.push(...await fetchGooglePlacesPhotos(place.name, place.town || '', Number(place.lat), Number(place.lng), MAX_PHOTOS));
  } catch (e) {
    warnOnce('google-places', e?.message || String(e));
  }

  // 2. Wikimedia Commons
  if (candidates.length < MAX_PHOTOS) {
    try {
      const wiki = await findCommonsPhoto(place.name, place.town || '', { cache });
      if (wiki?.src && trustedPhotoUrl(wiki.src, place.name)) {
        candidates.push({ url: wiki.src, source: 'wikimedia' });
      }
    } catch (e) {
      warnOnce('wikimedia', e?.message || String(e));
    }
  }

  // 3. English Wikipedia pageimages (free, no key needed)
  if (candidates.length < MAX_PHOTOS) {
    try {
      const wp = await fetchWikipediaPhoto(place.name, place.town || '');
      if (wp) candidates.push(wp);
    } catch (e) {
      warnOnce('wikipedia', e?.message || String(e));
    }
  }

  // 4. Google Custom Search Images
  if (candidates.length < MAX_PHOTOS) {
    try {
      candidates.push(...await fetchGoogleCsePhotos(place.name, place.town || '', MAX_PHOTOS - candidates.length));
    } catch (e) {
      warnOnce('google-cse', e?.message || String(e));
    }
  }

  const verified = [];
  const seen = new Set();
  for (const c of candidates) {
    if (seen.has(c.url)) continue;
    seen.add(c.url);
    const img = await verifyImage(c.url, MIRROR_SUPABASE && !DRY_RUN);
    if (!img) {
      if (VERBOSE) console.log(`skip  [unverified] ${c.url}`);
      continue;
    }
    verified.push({ ...c, img });
    if (verified.length >= MAX_PHOTOS) break;
  }
  return verified;
}

async function main() {
  await Promise.all([adminSpots.ready(), adminPhotos.ready()]);
  const cache = createPhotoCache();
  await cache.ready().catch(() => {});

  const queue = [];
  if (KIND === 'all' || KIND === 'spots') {
    for (const s of adminSpots.listSpots()) {
      if (!Array.isArray(s.photos) || !s.photos.length) {
        queue.push({ type: 'spot', id: s.id, name: s.name, town: s.town, lat: s.lat, lng: s.lng });
      }
    }
  }
  if (KIND === 'all' || KIND === 'restaurants' || KIND === 'tourist_spots') {
    for (const e of dataset.allEntries()) {
      if (KIND !== 'all' && e.kind !== KIND) continue;
      if (!Array.isArray(e.photos) || !e.photos.length) {
        queue.push({ type: 'dataset', id: e.id, name: e.name, town: e.town, lat: e.lat, lng: e.lng });
      }
    }
  }

  const batch = queue.slice(0, LIMIT);
  const bulkCache = readBulkCache();
  const providers = [
    PLACES_KEY ? 'Google Places' : null,
    'Wikimedia Commons',
    'Wikipedia',
    CSE_KEY && CSE_ID ? 'Google CSE' : null,
  ].filter(Boolean);

  console.log(`Found ${queue.length} places missing photos. Processing ${batch.length} (max ${MAX_PHOTOS}/place)${DRY_RUN ? ' [dry-run]' : ''}${MIRROR_SUPABASE ? ' [mirror-supabase]' : ''}...`);
  console.log(`Store: ${process.env.LAKBAI_STORE || 'file'} | Providers: ${providers.join(' -> ')}`);
  if (!PLACES_KEY) {
    console.log('Tip: set GOOGLE_PLACES_API_KEY in .env for high hit rates on local Pangasinan restaurants and resorts.');
  }

  let saved = 0;
  let missed = 0;
  let cacheHits = 0;
  let dirtyCache = false;
  for (const item of batch) {
    const cacheKey = `${item.type}:${item.id}`;
    const cachedEntry = !NO_CACHE && !REFRESH ? bulkCache[cacheKey] : null;
    const ttl = cachedEntry?.urls?.length ? HIT_TTL_MS : MISS_TTL_MS;
    const isFresh = Boolean(cachedEntry && typeof cachedEntry.at === 'number' && (Date.now() - cachedEntry.at < ttl));

    let finalUrls = [];
    let sourcesLabel = '';
    if (isFresh) {
      cacheHits += 1;
      finalUrls = Array.isArray(cachedEntry.urls) ? cachedEntry.urls.slice(0, MAX_PHOTOS) : [];
      sourcesLabel = cachedEntry.sources || 'cache';
    } else {
      const hits = await lookupPhotos(item, cache);
      if (hits.length) {
        for (let i = 0; i < hits.length; i++) {
          const h = hits[i];
          if (MIRROR_SUPABASE && !DRY_RUN && h.img?.bytes) {
            const cdnUrl = await uploadToSupabase(item.id, i, h.img);
            finalUrls.push(cdnUrl);
          } else {
            finalUrls.push(h.img.url || h.url);
          }
        }
        sourcesLabel = hits.map(h => h.source).join('+');
      }
      if (!NO_CACHE && !(DRY_RUN && MIRROR_SUPABASE)) {
        bulkCache[cacheKey] = { urls: finalUrls, sources: sourcesLabel, at: Date.now() };
        dirtyCache = true;
      }
      await sleep(DELAY_MS);
    }

    if (!finalUrls.length) {
      missed += 1;
      console.log(`miss  [${item.type}] ${item.name} (${item.town || 'Pangasinan'})${isFresh ? ' [cached]' : ''}`);
    } else {
      saved += 1;
      console.log(`ok    [${sourcesLabel}${isFresh ? ':cached' : ''}] ${item.name} -> ${finalUrls[0]}`);
      if (!DRY_RUN) {
        if (item.type === 'spot') {
          await adminSpots.updateSpot(item.id, { photos: finalUrls });
        } else {
          await adminPhotos.setPhotos(item.id, finalUrls);
        }
      }
    }
  }

  if (dirtyCache) writeBulkCache(bulkCache);
  await cache.flush().catch(() => {});
  if (cacheHits) console.log(`Cache hits: ${cacheHits}/${batch.length} (skipped redundant API calls).`);
  console.log(`\nDone. Matched ${saved}/${batch.length}, missed ${missed}.${DRY_RUN ? ' (dry-run: nothing saved)' : ''}`);
}

main().catch(err => {
  console.error('Bulk fetch failed:', err?.message || err);
  process.exit(1);
});
