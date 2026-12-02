// Admin-managed festivals store.
//
// The 30 curated festivals ship inside `server/data/festivals-base.json` (the
// client keeps its own bundled copy for offline use). This module layers a
// persisted patch document on top so an admin can add, edit, delete and attach
// photos without editing code:
//
//   { patches: { [baseId]: patchFields }, added: [fullFestival], deleted: [baseId] }
//
// Deleting a curated festival hides it (it is added to `deleted`); deleting an
// admin-added one removes it outright. Same Supabase/JSON backend as spots.
const path = require('path');
const { createJsonStore } = require('./jsonStore.js');
const { inBox } = require('./places.js');
const BASE = require('./data/festivals-base.json');

function dataFile(){
  return process.env.LAKBAI_ADMIN_FESTIVALS_FILE || path.join(__dirname, 'data', 'admin-festivals.json');
}

function normalizeDoc(raw){
  return {
    patches: (raw && raw.patches && typeof raw.patches === 'object' && !Array.isArray(raw.patches)) ? raw.patches : {},
    added: Array.isArray(raw && raw.added) ? raw.added : [],
    deleted: Array.isArray(raw && raw.deleted) ? raw.deleted : [],
  };
}

const store = createJsonStore({
  name: 'admin-festivals',
  file: dataFile,
  defaults: () => ({ patches: {}, added: [], deleted: [] }),
  normalize: normalizeDoc,
});

const isHttpUrl = v => {
  try {
    const u = new URL(String(v));
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch { return false; }
};

const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** Base rows use "District 5"; accept 5 / "5" / "district 5" and normalise. */
function normalizeDistrict(value){
  if (value === undefined || value === null || String(value).trim() === '') return '';
  const m = String(value).match(/([1-6])/);
  if (!m) return null;
  return 'District ' + m[1];
}

function intInRange(value, min, max){
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

/**
 * Validate and clean one festival payload. `partial` is used by PUT so an admin
 * can change only the photos, or only the name.
 */
function validateFestival(data, partial = false){
  const errors = [];
  const out = { ...(data || {}) };

  if (!partial || out.name !== undefined){
    const name = String(out.name ?? '').trim();
    if (!name) errors.push('name is required');
    else if (name.length > 140) errors.push('name too long (max 140 chars)');
    else out.name = name;
  }

  if (!partial || out.town !== undefined){
    const town = String(out.town ?? '').trim();
    if (!town) errors.push('town is required');
    else if (town.length > 80) errors.push('town too long (max 80 chars)');
    else out.town = town;
  }

  if (out.district !== undefined){
    const district = normalizeDistrict(out.district);
    if (district === null) errors.push('district must be 1..6');
    else out.district = district;
  }

  if (!partial || out.month !== undefined){
    const month = intInRange(out.month, 1, 12);
    if (month === null) errors.push('month must be 1..12');
    else out.month = month;
  }
  if (!partial || out.day !== undefined){
    const day = intInRange(out.day, 1, 31);
    if (day === null) errors.push('day must be 1..31');
    else out.day = day;
  }
  if (out.endMonth !== undefined && out.endMonth !== null && out.endMonth !== ''){
    const endMonth = intInRange(out.endMonth, 1, 12);
    if (endMonth === null) errors.push('endMonth must be 1..12');
    else out.endMonth = endMonth;
  }
  if (out.endDay !== undefined && out.endDay !== null && out.endDay !== ''){
    const endDay = intInRange(out.endDay, 1, 31);
    if (endDay === null) errors.push('endDay must be 1..31');
    else out.endDay = endDay;
  }

  if (out.vague !== undefined) out.vague = Boolean(out.vague);

  if (out.dateLabel !== undefined) out.dateLabel = String(out.dateLabel ?? '').slice(0, 300);
  if (out.blurb !== undefined) out.blurb = String(out.blurb ?? '').slice(0, 2000);

  if (out.whatToDo !== undefined){
    if (!Array.isArray(out.whatToDo)) errors.push('whatToDo must be an array');
    else out.whatToDo = out.whatToDo.map(s => String(s ?? '').trim()).filter(Boolean).slice(0, 12);
  }

  if (out.photos !== undefined){
    if (!Array.isArray(out.photos)) errors.push('photos must be an array of URLs');
    else {
      out.photos = out.photos.map(p => String(p ?? '').trim()).filter(Boolean).slice(0, 20);
      const bad = out.photos.find(p => !isHttpUrl(p));
      if (bad) errors.push('photo URLs must be http(s) — got: ' + bad);
    }
  }

  if (out.source !== undefined && String(out.source ?? '').trim() !== ''){
    const source = String(out.source).trim();
    if (!isHttpUrl(source)) errors.push('source must be an http(s) URL');
    else out.source = source;
  }

  const hasLng = out.lng !== undefined && out.lng !== null && out.lng !== '';
  const hasLat = out.lat !== undefined && out.lat !== null && out.lat !== '';
  if (hasLng || hasLat){
    if (hasLng !== hasLat) errors.push('lng and lat must be set together');
    else {
      const lng = Number(out.lng), lat = Number(out.lat);
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) errors.push('lng and lat must be numbers');
      else if (!inBox(lng, lat)) errors.push('coordinates outside Pangasinan bbox — must stay in 119.7..120.95, 15.6..16.5');
      else { out.lng = lng; out.lat = lat; }
    }
  }

  if (errors.length){
    const e = new Error(errors.join('; '));
    e.status = 400;
    throw e;
  }
  return out;
}

function merged(base, patch){
  return { ...base, ...patch, id: base.id };
}

function listFestivals(){
  const doc = store.read();
  const deleted = new Set(doc.deleted);
  const curated = BASE
    .filter(f => !deleted.has(f.id))
    .map(f => (doc.patches[f.id] ? merged(f, doc.patches[f.id]) : { ...f }));
  const added = doc.added
    .filter(f => f && f.id && !deleted.has(f.id))
    .map(f => ({ ...f }));
  return [...curated, ...added];
}

function nextId(name, town, doc = store.read()){
  const base = 'festival-' + (slug(name + '-' + town) || 'new');
  const taken = new Set([...BASE.map(f => f.id), ...doc.added.map(f => f.id)]);
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(base + '-' + n)) n++;
  return base + '-' + n;
}

async function createFestival(data){
  const clean = validateFestival({ ...(data || {}) });
  await store.ready();
  const doc = store.read();
  let id;
  if (clean.id !== undefined && String(clean.id).trim() !== ''){
    id = slug(clean.id);
    if (!id) {
      const e = new Error('id must contain letters or numbers');
      e.status = 400;
      throw e;
    }
    const taken = new Set([...BASE.map(f => f.id), ...doc.added.map(f => f.id)]);
    if (taken.has(id)) {
      const e = new Error('id already exists: ' + id);
      e.status = 409;
      throw e;
    }
  } else {
    id = nextId(clean.name, clean.town, doc);
  }
  const festival = {
    id,
    name: clean.name,
    town: clean.town,
    district: clean.district || '',
    month: clean.month,
    day: clean.day,
    endMonth: clean.endMonth || clean.month,
    endDay: clean.endDay || clean.day,
    vague: Boolean(clean.vague),
    dateLabel: clean.dateLabel || '',
    blurb: clean.blurb || '',
    whatToDo: clean.whatToDo || [],
    photos: clean.photos || [],
    source: clean.source || '',
    ...(clean.lng != null ? { lng: clean.lng, lat: clean.lat } : {}),
  };
  // An id that a curated festival used after deletion is revived, not duplicated.
  doc.deleted = doc.deleted.filter(d => d !== id);
  doc.added.push(festival);
  await store.write(doc);
  return festival;
}

async function updateFestival(id, patchData){
  await store.ready();
  const doc = store.read();
  const base = BASE.find(f => f.id === id);
  const addedIdx = doc.added.findIndex(f => f.id === id);
  if (!base && addedIdx === -1){
    const e = new Error('Festival not found: ' + id);
    e.status = 404;
    throw e;
  }
  const clean = validateFestival({ ...(patchData || {}) }, true);
  delete clean.id; // ids are links; changing one would orphan a saved row
  doc.deleted = doc.deleted.filter(d => d !== id);
  if (addedIdx !== -1){
    const updated = { ...doc.added[addedIdx], ...clean, id };
    doc.added[addedIdx] = updated;
    await store.write(doc);
    return updated;
  }
  doc.patches[id] = { ...(doc.patches[id] || {}), ...clean };
  await store.write(doc);
  return merged(base, doc.patches[id]);
}

async function deleteFestival(id){
  await store.ready();
  const doc = store.read();
  const base = BASE.find(f => f.id === id);
  const addedIdx = doc.added.findIndex(f => f.id === id);
  if (!base && addedIdx === -1){
    const e = new Error('Festival not found: ' + id);
    e.status = 404;
    throw e;
  }
  if (addedIdx !== -1) doc.added.splice(addedIdx, 1);
  else if (!doc.deleted.includes(id)) doc.deleted.push(id);
  await store.write(doc);
  return { id, deleted: true };
}

function ready(){ return store.ready(); }

module.exports = {
  listFestivals,
  createFestival,
  updateFestival,
  deleteFestival,
  validateFestival,
  ready,
  BASE,
  _file: dataFile,
};