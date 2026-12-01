#!/usr/bin/env node
/**
 * Smart bulk photo fetcher for LakbAI spots and dataset places.
 *
 * Waterfall per place (highest quality for Pangasinan first):
 *   1. Google Places API (New)  (set GOOGLE_PLACES_API_KEY or GOOGLE_MAPS_API_KEY)
 *      Best coverage for Pangasinan restaurants, cafes, resorts, and local spots.
 *   2. Wikimedia Commons        (free, no key needed; via server/photos.js)
 *      Best for major beaches, churches, falls, lighthouses, and plazas.
 *   3. Google Custom Search     (set GOOGLE_CSE_API_KEY + GOOGLE_CSE_ID)
 *      Fallback web image search with social-CDN and brochure/flyer filtering.
 *
 * Every candidate URL is verified (HTTP 200, image/* MIME, >= 15 KB) before saving.
 * Pass --mirror-supabase to download and re-host verified photos in your public
 * Supabase `place-photos` bucket so links never expire or get hotlink-blocked.
 *
 * Usage:
 *   node scripts/bulk-fetch-photos.mjs --dry-run --limit=20
 *   node scripts/bulk-fetch-photos.mjs --supabase --mirror-supabase
 *   node scripts/bulk-fetch-photos.mjs --kind=restaurants --max-photos=3
 */
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, '..');

try {
  require('dotenv').config({ path: path.join(rootDir, '.env') });
} catch {
  // dotenv optional when env vars are exported in the shell
}

const args = process.argv.slice(2);
const flag = name => args.includes(`--${name}`);
const opt = (name, fallback = '') => {
  const hit = args.find(a => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};

if (flag('supabase')) process.env.LAKBAI_STORE = 'supabase';
const DRY_RUN = flag('dry-run');
const MIRROR_SUPABASE = flag('mirror-supabase');
const KIND = opt('kind', 'all').toLowerCase();
const LIMIT = Number(opt('limit', '0')) || Infinity;
const MAX_PHOTOS = Math.min(5, Math.max(1, Number(opt('max-photos', '1')) || 1));
const DELAY_MS = Number(opt('delay', '350')) || 350;
const MIN_IMAGE_BYTES = 15 * 1024;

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
const MIME_TO_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/** Verify the URL returns a real, non-tiny image and optionally return its bytes. */
async function verifyImage(url, needBytes = false) {
  if (!isHttp(url) || BLOCKED_HOSTS.test(url)) return null;
  try {
    const r = await fetch(url, {
      method: needBytes ? 'GET' : 'HEAD',
      redirect: 'follow',
      signal: AbortSignal.timeout(8000),
      headers: { 'User-Agent': 'LakbAI-PhotoFetcher/1.0' },
    });
    if (!r.ok) {
      if (!needBytes && r.status === 405) return verifyImage(url, true);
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

/** Upload verified image bytes into Supabase public `place-photos` bucket for permanent CDN URLs. */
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
    throw new Error(`Supabase upload failed (HTTP ${r.status}): ${body.slice(0, 120)}`);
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
  if (!r.ok) return [];
  const data = await r.json();
  const photos = (data?.places?.[0]?.photos || []).slice(0, maxCount);
  const urls = [];
  for (const p of photos) {
    if (!p?.name) continue;
    const mediaUrl = `https://places.googleapis.com/v1/${p.name}/media?maxWidthPx=960&skipHttpRedirect=true&key=${encodeURIComponent(PLACES_KEY)}`;
    const m = await fetch(mediaUrl, { signal: AbortSignal.timeout(8000) });
    if (!m.ok) continue;
    const media = await m.json();
    const uri = media?.photoUri;
    if (isHttp(uri) && trustedPhotoUrl(uri, name)) urls.push({ url: uri, source: 'google-places' });
  }
  return urls;
}

async function fetchGoogleCsePhotos(name, town, maxCount) {
  if (!CSE_KEY || !CSE_ID) return [];
  const q = `${name} ${town} Pangasinan`.trim();
  const url = `https://www.googleapis.com/customsearch/v1?key=${encodeURIComponent(CSE_KEY)}&cx=${encodeURIComponent(CSE_ID)}&q=${encodeURIComponent(q)}&searchType=image&num=6&imgSize=large&safe=active`;
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) return [];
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

  // 1. Google Places API (New) - best for local Pangasinan restaurants, cafes, resorts
  try {
    candidates.push(...await fetchGooglePlacesPhotos(place.name, place.town || '', Number(place.lat), Number(place.lng), MAX_PHOTOS));
  } catch { /* fall through */ }

  // 2. Wikimedia Commons - free, CC-licensed landmarks & beaches
  if (candidates.length < MAX_PHOTOS) {
    try {
      const wiki = await findCommonsPhoto(place.name, place.town || '', { cache });
      if (wiki?.src && trustedPhotoUrl(wiki.src, place.name)) {
        candidates.push({ url: wiki.src, source: 'wikimedia' });
      }
    } catch { /* fall through */ }
  }

  // 3. Google Custom Search Images - fallback
  if (candidates.length < MAX_PHOTOS) {
    try {
      candidates.push(...await fetchGoogleCsePhotos(place.name, place.town || '', MAX_PHOTOS - candidates.length));
    } catch { /* fall through */ }
  }

  const verified = [];
  const seen = new Set();
  for (const c of candidates) {
    if (seen.has(c.url)) continue;
    seen.add(c.url);
    const img = await verifyImage(c.url, MIRROR_SUPABASE && !DRY_RUN);
    if (!img) continue;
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
  console.log(`Found ${queue.length} places missing photos. Processing ${batch.length} (max ${MAX_PHOTOS}/place)${DRY_RUN ? ' [dry-run]' : ''}${MIRROR_SUPABASE ? ' [mirror-supabase]' : ''}...`);
  console.log(`Providers: ${PLACES_KEY ? 'Google Places -> ' : ''}Wikimedia Commons${CSE_KEY && CSE_ID ? ' -> Google CSE' : ''}`);
  if (!PLACES_KEY) {
    console.log('Tip: set GOOGLE_PLACES_API_KEY in .env for the best hit rate on Pangasinan restaurants and local spots.');
  }

  let saved = 0;
  let missed = 0;
  for (const item of batch) {
    const hits = await lookupPhotos(item, cache);
    if (!hits.length) {
      missed += 1;
      console.log(`miss  [${item.type}] ${item.name} (${item.town || 'Pangasinan'})`);
    } else {
      const finalUrls = [];
      for (let i = 0; i < hits.length; i++) {
        const h = hits[i];
        if (MIRROR_SUPABASE && !DRY_RUN && h.img?.bytes) {
          const cdnUrl = await uploadToSupabase(item.id, i, h.img);
          finalUrls.push(cdnUrl);
        } else {
          finalUrls.push(h.img.url || h.url);
        }
      }
      saved += 1;
      console.log(`ok    [${hits.map(h => h.source).join('+')}] ${item.name} -> ${finalUrls.length} photo(s)`);
      if (!DRY_RUN) {
        if (item.type === 'spot') {
          await adminSpots.updateSpot(item.id, { photos: finalUrls });
        } else {
          await adminPhotos.setPhotos(item.id, finalUrls);
        }
      }
    }
    await sleep(DELAY_MS);
  }

  await cache.flush().catch(() => {});
  console.log(`\nDone. Matched ${saved}/${batch.length}, missed ${missed}.${DRY_RUN ? ' (dry-run: nothing saved)' : ''}`);
}

main().catch(err => {
  console.error('Bulk fetch failed:', err?.message || err);
  process.exit(1);
});
