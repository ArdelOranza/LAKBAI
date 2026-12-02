// Admin-managed spots store (separate admin app reads/writes through this).
//
// Base catalogue lives in spots.js (hard-coded official list). This module
// layers a small persisted patch file on top so admins can edit names,
// coords, categories, blurbs and REAL photo URLs without editing code.
// File layout: { patches: { [baseId]: patchFields }, added: [fullSpot], deleted: [baseId] }
const path = require('path');
const { SPOTS } = require('./spots.js');
const { photoFor } = require('./spotPhotos.js');
const { createJsonStore } = require('./jsonStore.js');
const { inBox } = require('./places.js');

function dataFile(){
  return process.env.LAKBAI_ADMIN_FILE || path.join(__dirname, 'data', 'admin-spots.json');
}

function normalizeDoc(raw){
  return {
    patches: (raw && raw.patches && typeof raw.patches === 'object' && !Array.isArray(raw.patches)) ? raw.patches : {},
    added: Array.isArray(raw && raw.added) ? raw.added : [],
    deleted: Array.isArray(raw && raw.deleted) ? raw.deleted : [],
  };
}

// Production keeps this document in Supabase (Render has no persistent disk);
// local dev and tests keep using the JSON file. See jsonStore.js.
const store = createJsonStore({
  name: 'admin-spots',
  file: dataFile,
  defaults: () => ({ patches: {}, added: [], deleted: [] }),
  normalize: normalizeDoc,
});

let _version = 0;
const listeners = new Set();

function version(){ return _version; }

function onChange(fn){
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

function notifyChange(event){
  _version += 1;
  for (const fn of listeners){
    try { fn({ version: _version, ...event }); } catch { /* listener error must not break save */ }
  }
}

function readDoc(){ return store.read(); }
function writeDoc(doc){ return store.write(doc); }
function ready(){ return store.ready(); }

const isHttpUrl = v => {
  try {
    const u = new URL(String(v));
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch { return false; }
};

const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function validateSpot(data, partial = false){
  const errors = [];
  if (!partial || data.name !== undefined){
    const name = String(data.name ?? '').trim();
    if (!name) errors.push('name is required');
    else if (name.length > 140) errors.push('name too long (max 140 chars)');
    else data.name = name;
  }
  if (!partial || data.town !== undefined){
    const town = String(data.town ?? '').trim();
    if (!town) errors.push('town is required');
    else if (town.length > 80) errors.push('town too long (max 80 chars)');
    else data.town = town;
  }
  if (data.district !== undefined && data.district !== null && data.district !== ''){
    if (!['1','2','3','4','5','6'].includes(String(data.district))) errors.push('district must be 1..6');
    else data.district = String(data.district);
  }
  if ((data.lng !== undefined && data.lng !== null) || (data.lat !== undefined && data.lat !== null)){
    const lng = data.lng === null || data.lng === '' ? null : Number(data.lng);
    const lat = data.lat === null || data.lat === '' ? null : Number(data.lat);
    if ((lng === null) !== (lat === null)) errors.push('lng and lat must be set together');
    else if (lng !== null){
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) errors.push('lng and lat must be numbers');
      else if (!inBox(lng, lat)) errors.push('coordinates outside Pangasinan bbox — must stay in 119.7..120.95, 15.6..16.5');
    }
    data.lng = lng; data.lat = lat;
  }
  if (data.categories !== undefined){
    if (!Array.isArray(data.categories)) errors.push('categories must be an array');
    else data.categories = data.categories.map(c => String(c).trim()).filter(Boolean).slice(0, 8);
  }
  if (data.blurb !== undefined){
    data.blurb = String(data.blurb ?? '').slice(0, 2000);
  }
  if (data.photos !== undefined){
    if (!Array.isArray(data.photos)) errors.push('photos must be an array of URLs');
    else {
      data.photos = data.photos.map(p => String(p).trim()).filter(Boolean).slice(0, 20);
      const bad = data.photos.find(p => !isHttpUrl(p));
      if (bad) errors.push('photo URLs must be http(s) — got: ' + bad);
    }
  }
  if (errors.length) {
    const e = new Error(errors.join('; '));
    e.status = 400;
    throw e;
  }
  return data;
}

function mergeOne(base, patch){
  const photos = patch.photos ?? base.photos ?? [];
  return {
    ...base,
    ...patch,
    id: patch.id || base.id,
    photos,
    categories: patch.categories ?? base.categories ?? [],
    // hierarchy: admin/curated photos are JSON (1st), else Mapbox fallback
    photoSource: (photos && photos[0]) ? 'json' : 'mapbox',
    photo: (photos && photos[0]) || null,
  };
}

/** Wikimedia fills only unedited empty spots: a curated/admin photo always
 *  wins, an explicit admin photo clear is respected, and a spot with no photo
 *  mapping keeps the Mapbox fallback (client-side). */
function withWikimedia(s, skipWikimedia = false){
  if (skipWikimedia || (s.photos || []).length) return s;
  const p = photoFor(s.id);
  if (!p) return s;
  return { ...s, photos: [p.src], photo: p.src, photoSource: 'wikimedia', photoPage: p.page };
}

function listSpots(){
  const doc = readDoc();
  const deleted = new Set(doc.deleted);
  const tagged = s => ({
    ...s,
    photos: s.photos || [],
    categories: s.categories || [],
    photoSource: s.photos && s.photos[0] ? 'json' : 'mapbox',
    photo: (s.photos && s.photos[0]) || null,
  });
  const patched = SPOTS
    .filter(s => !deleted.has(s.id))
    .map(s => {
      const patch = doc.patches[s.id];
      if (!patch) return withWikimedia(tagged(s), false);
      const photosCleared = Object.prototype.hasOwnProperty.call(patch, 'photos') && Array.isArray(patch.photos) && patch.photos.length === 0;
      return withWikimedia(mergeOne(s, patch), photosCleared);
    });
  const added = doc.added
    .filter(s => s && s.id && !deleted.has(s.id))
    .map(s => withWikimedia(tagged(s), Boolean(s.photosCleared)));
  return [...patched, ...added];
}

function getSpot(id){
  return listSpots().find(s => s.id === id) || null;
}

function nextCustomId(name, town, doc = readDoc()){
  const base = 'custom-' + (slug(name + '-' + town) || 'spot') ;
  const taken = new Set([...SPOTS.map(s => s.id), ...doc.added.map(s => s.id)]);
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(base + '-' + n)) n++;
  return base + '-' + n;
}

async function createSpot(data){
  const clean = validateSpot({ ...(data || {}) });
  await ready();
  const doc = readDoc();
  // An explicit id is honoured only when it survives slugging and is unused:
  // otherwise the spot is written with an empty/duplicate id, which means it
  // either never shows up in listSpots() or collides with a curated pin.
  let id;
  if (clean.id !== undefined && clean.id !== null && String(clean.id).trim() !== ''){
    id = slug(clean.id);
    if (!id) {
      const e = new Error('id must contain letters or numbers');
      e.status = 400;
      throw e;
    }
    const taken = new Set([...SPOTS.map(s => s.id), ...doc.added.map(s => s.id)]);
    if (taken.has(id)) {
      const e = new Error('id already exists: ' + id);
      e.status = 409;
      throw e;
    }
  } else {
    id = nextCustomId(clean.name, clean.town, doc);
  }
  const spot = {
    id,
    name: clean.name,
    town: clean.town,
    district: clean.district ? String(clean.district) : '1',
    categories: clean.categories || ['Heritage','Cultural'],
    blurb: clean.blurb || '',
    photos: clean.photos || [],
    photo: (clean.photos && clean.photos[0]) || null,
    photoSource: (clean.photos && clean.photos[0]) ? 'json' : 'mapbox',
    lng: clean.lng ?? null,
    lat: clean.lat ?? null,
  };
  // revive from deleted if id collides with a deleted base id
  doc.deleted = doc.deleted.filter(d => d !== id);
  doc.added.push(spot);
  await writeDoc(doc);
  notifyChange({ type: 'create', id });
  return spot;
}

async function updateSpot(id, patchData){
  await ready();
  const doc = readDoc();
  const base = SPOTS.find(s => s.id === id);
  const addedIdx = doc.added.findIndex(s => s.id === id);
  if (!base && addedIdx === -1){
    const e = new Error('Spot not found: ' + id);
    e.status = 404;
    throw e;
  }
  const clean = validateSpot({ ...(patchData || {}) }, true);
  delete clean.id; // id is immutable via patch (would orphan links)
  const explicitPhotos = Object.prototype.hasOwnProperty.call(clean, 'photos');
  // undel when patching (editing a deleted base un-deletes it via patch path)
  doc.deleted = doc.deleted.filter(d => d !== id);
  if (addedIdx !== -1){
    const updated = { ...doc.added[addedIdx], ...clean, id };
    const photos = Array.isArray(updated.photos) ? updated.photos : [];
    updated.photos = photos;
    updated.photo = photos[0] || null;
    updated.photoSource = photos[0] ? 'json' : 'mapbox';
    if (explicitPhotos && photos.length === 0) updated.photosCleared = true;
    else if (photos.length > 0) delete updated.photosCleared;
    doc.added[addedIdx] = updated;
    await writeDoc(doc);
    notifyChange({ type: 'update', id });
    return withWikimedia(updated, Boolean(updated.photosCleared));
  }
  doc.patches[id] = { ...(doc.patches[id] || {}), ...clean };
  await writeDoc(doc);
  notifyChange({ type: 'update', id });
  const patch = doc.patches[id];
  const photosCleared = Object.prototype.hasOwnProperty.call(patch, 'photos') && Array.isArray(patch.photos) && patch.photos.length === 0;
  return withWikimedia(mergeOne(base, { ...patch }), photosCleared);
}

async function deleteSpot(id){
  await ready();
  const doc = readDoc();
  const base = SPOTS.find(s => s.id === id);
  const addedIdx = doc.added.findIndex(s => s.id === id);
  if (!base && addedIdx === -1){
    const e = new Error('Spot not found: ' + id);
    e.status = 404;
    throw e;
  }
  if (addedIdx !== -1) doc.added.splice(addedIdx, 1);
  else if (!doc.deleted.includes(id)) doc.deleted.push(id);
  await writeDoc(doc);
  notifyChange({ type: 'delete', id });
  return { id, deleted: true };
}

const crypto = require('crypto');
const { promisify } = require('util');
const scrypt = promisify(crypto.scrypt);
const TOKEN_MAX_BYTES = 256;

// Hashed admin auth: ADMIN_TOKEN (plain, in .env) is hashed once at
// first use with scrypt + random salt and never kept as plain afterwards.
// Set ADMIN_TOKEN_HASH=scrypt$saltHex$hashHex to persist a precomputed hash.
//
// scrypt is deliberately async: it is CPU-heavy by design, and the sync form
// blocks the event loop for the whole hash. A token check must not stall every
// other request on the API. The first plain-token check pays one hash, then the
// derived entry is cached for the life of the process.
//
// A malformed ADMIN_TOKEN_HASH is a configuration error: admin is disabled
// (503) rather than every request throwing a 500 from Buffer.from/hex parsing.
let cache = { key: null, entry: null, pending: null };

/** Parsed hash, `null` when none is set, or `undefined` when the value is malformed. */
function parsePrecomputed(pre){
  if (!pre) return null;
  if (!pre.startsWith('scrypt$')) return undefined;
  const parts = pre.split('$');
  if (parts.length !== 3) return undefined;
  const [, saltHex, hashHex] = parts;
  if (!/^[0-9a-f]+$/i.test(saltHex) || !/^[0-9a-f]+$/i.test(hashHex)) return undefined;
  if (saltHex.length < 16 || hashHex.length < 32 || saltHex.length > 1024 || hashHex.length > 1024) return undefined;
  return { salt: Buffer.from(saltHex, 'hex'), hash: Buffer.from(hashHex, 'hex') };
}

async function tokenHash(){
  const plain = process.env.ADMIN_TOKEN || '';
  const pre = process.env.ADMIN_TOKEN_HASH || '';
  const key = plain + '\n' + pre;
  if (cache.key === key) return cache.pending || cache.entry;
  const parsed = parsePrecomputed(pre);
  if (parsed !== null){
    // Precomputed (valid) or malformed (undefined → disabled). Cheap and sync.
    cache = { key, entry: parsed || null, pending: null };
    return cache.entry;
  }
  if (!plain){ cache = { key, entry: null, pending: null }; return null; }
  const pending = (async () => {
    const salt = crypto.randomBytes(16);
    const hash = await scrypt(plain, salt, 64);
    return { salt, hash };
  })();
  cache = { key, entry: null, pending };
  try {
    const entry = await pending;
    if (cache.key === key) cache = { key, entry, pending: null };
    return entry;
  } catch {
    if (cache.key === key) cache = { key, entry: null, pending: null };
    return null;
  }
}

async function matchesToken(presented){
  const s = String(presented || '');
  if (!s || Buffer.byteLength(s, 'utf8') > TOKEN_MAX_BYTES) return false;
  const entry = await tokenHash();
  if (!entry) return false;
  const presentedHash = await scrypt(s, entry.salt, entry.hash.length);
  return presentedHash.length === entry.hash.length && crypto.timingSafeEqual(presentedHash, entry.hash);
}

async function requireAdmin(req, res, next){
  try {
    if (!(await tokenHash())){
      return res.status(503).json({ error: 'Admin disabled: set ADMIN_TOKEN or ADMIN_TOKEN_HASH on the server.' });
    }
    const got = (req.headers && (req.headers['x-admin-token'] || req.headers['X-Admin-Token'])) || '';
    if (!(await matchesToken(got))){
      return res.status(401).json({ error: 'Unauthorized — admin token required.' });
    }
    return next();
  } catch {
    // A hashing failure is an auth failure, never an unhandled rejection in
    // Express 4 (which would hang the request until the socket times out).
    return res.status(401).json({ error: 'Unauthorized — admin token required.' });
  }
}

module.exports = { listSpots, getSpot, createSpot, updateSpot, deleteSpot, validateSpot, requireAdmin, inBox, ready, version, onChange, _file: dataFile };
