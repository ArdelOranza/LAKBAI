// Admin-managed photo overlay for read-only dataset entries (restaurants,
// tourist spots, stays, etc.).
//
// Dataset rows come from server/data/*.json and are never rewritten by the
// admin app. Photos an editor adds live here, keyed by the place's stable
// dataset id, and dataset.js layers them on at read time.
// File layout: { places: { [id]: { photos: [url, ...] } } }
const path = require('path');
const { createJsonStore } = require('./jsonStore.js');

function dataFile(){
  return process.env.LAKBAI_ADMIN_PHOTOS_FILE || path.join(__dirname, 'data', 'admin-photos.json');
}

const isHttpUrl = v => {
  try {
    const u = new URL(String(v));
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch { return false; }
};

function normalizeDoc(raw){
  const src = raw && raw.places && typeof raw.places === 'object' && !Array.isArray(raw.places) ? raw.places : {};
  const places = {};
  for (const [id, v] of Object.entries(src)){
    const photos = Array.isArray(v && v.photos) ? v.photos.filter(isHttpUrl).map(String) : [];
    if (photos.length) places[id] = { photos };
  }
  const deleted = Array.isArray(raw && raw.deleted)
    ? [...new Set(raw.deleted.map(x => String(x || '').trim()).filter(Boolean))]
    : [];
  return { places, deleted };
}

// Supabase in production, JSON file locally. See jsonStore.js.
const store = createJsonStore({
  name: 'admin-photos',
  file: dataFile,
  defaults: () => ({ places: {}, deleted: [] }),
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

function cleanPhotos(list){
  if (!Array.isArray(list)) {
    const e = new Error('photos must be an array of URLs');
    e.status = 400;
    throw e;
  }
  const photos = list.map(p => String(p).trim()).filter(Boolean).slice(0, 20);
  const bad = photos.find(p => !isHttpUrl(p));
  if (bad) {
    const e = new Error('photo URLs must be http(s) — got: ' + bad);
    e.status = 400;
    throw e;
  }
  return photos;
}

function allPhotos(){
  return readDoc().places;
}

function photosFor(id){
  const hit = readDoc().places[String(id)];
  return hit ? hit.photos.slice() : [];
}

async function setPhotos(id, list){
  const key = String(id == null ? '' : id).trim();
  if (!key) {
    const e = new Error('place id is required');
    e.status = 400;
    throw e;
  }
  const photos = cleanPhotos(list);
  await ready();
  const doc = readDoc();
  if (photos.length) doc.places[key] = { photos };
  else delete doc.places[key];
  await writeDoc(doc);
  notifyChange({ type: 'setPhotos', id: key, photos });
  return { id: key, photos };
}

function deletedIds(){
  const list = readDoc().deleted;
  return new Set(Array.isArray(list) ? list : []);
}

async function deletePlace(id){
  const key = String(id == null ? '' : id).trim();
  if (!key) {
    const e = new Error('place id is required');
    e.status = 400;
    throw e;
  }
  await ready();
  const doc = readDoc();
  if (!Array.isArray(doc.deleted)) doc.deleted = [];
  if (!doc.deleted.includes(key)) doc.deleted.push(key);
  delete doc.places[key];
  await writeDoc(doc);
  notifyChange({ type: 'deletePlace', id: key });
  return { id: key, deleted: true };
}

module.exports = { allPhotos, photosFor, setPhotos, deletePlace, deletedIds, cleanPhotos, ready, version, onChange, _file: dataFile };
