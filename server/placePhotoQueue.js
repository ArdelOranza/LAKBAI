// Photos travellers add to places that have none.
//
// The upload itself goes to the existing private `place-submissions` bucket,
// inside the traveller's own folder (Storage RLS enforces that). The pending
// record lives in the `place-photo-submissions` admin document, so this feature
// needs no new Postgres table and no new migration. An approval copies each
// object into the public `place-photos` bucket and attaches the public URLs to
// the place through the same overlay the admin photo editor already uses.
//
// Store and fetch are injected so the PostgREST/Storage calls are testable
// without a database or a bucket.
const path = require('path');
const { randomUUID } = require('crypto');
const { createJsonStore } = require('./jsonStore.js');
const adminSpots = require('./adminSpots.js');
const adminPhotos = require('./adminPhotos.js');

const PRIVATE_BUCKET = 'place-submissions';
const PUBLIC_BUCKET = 'place-photos';
const MAX_PHOTOS = 3;
const MAX_PHOTO_URLS = 20;
const NOTE_MIN = 5;
const NOTE_MAX = 200;
const SIGNED_URL_SECONDS = 60;
const FETCH_TIMEOUT_MS = 10000;

// <user-id>/<file>.<jpg|jpeg|png|webp>. The prefix is checked against the
// verified uploader, so an approval can never publish another traveller's file.
const SAFE_PATH = /^([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9._-]{1,120})\.(jpe?g|png|webp)$/i;

function envConfig(){
  const url = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = String(process.env.SUPABASE_SERVICE_KEY || '').trim();
  if (!url || !key) return null;
  return { url, key };
}

function dataFile(){
  return process.env.LAKBAI_PLACE_PHOTOS_FILE || path.join(__dirname, 'data', 'place-photo-submissions.json');
}

function httpError(status, message){
  const e = new Error(message);
  e.status = status;
  return e;
}

function normalizeDoc(raw){
  const list = Array.isArray(raw && raw.submissions) ? raw.submissions : [];
  const submissions = list
    .filter(row => row && row.id && row.place_id && row.user_id && Array.isArray(row.paths) && row.paths.length)
    .map(row => ({
      id: String(row.id),
      place_id: String(row.place_id),
      place_name: String(row.place_name || ''),
      town: String(row.town || ''),
      user_id: String(row.user_id),
      paths: row.paths.map(String).slice(0, MAX_PHOTOS),
      status: ['pending', 'approved', 'rejected'].includes(row.status) ? row.status : 'pending',
      review_note: row.review_note || null,
      published: Array.isArray(row.published) ? row.published.map(String) : [],
      created_at: row.created_at || null,
      reviewed_at: row.reviewed_at || null,
    }));
  return { submissions };
}

const defaultStore = createJsonStore({
  name: 'place-photo-submissions',
  file: dataFile,
  defaults: () => ({ submissions: [] }),
  normalize: normalizeDoc,
});

/** Copy the approved objects into the public bucket, then attach them. */
async function defaultAttachPhoto(placeId, urls){
  const id = String(placeId);
  if (id.startsWith('community-')){
    // A community pin's photo field belongs to its place_submissions row.
    throw httpError(400, 'Community pins are edited from the Submissions queue.');
  }
  await adminSpots.ready();
  await adminPhotos.ready();
  const spot = adminSpots.getSpot(id);
  if (spot){
    const existing = Array.isArray(spot.photos) ? spot.photos : [];
    const photos = [...new Set([...existing, ...urls])].slice(0, MAX_PHOTO_URLS);
    await adminSpots.updateSpot(id, { photos });
    return photos;
  }
  const existing = adminPhotos.photosFor(id);
  const photos = [...new Set([...existing, ...urls])].slice(0, MAX_PHOTO_URLS);
  await adminPhotos.setPhotos(id, photos);
  return photos;
}

function createStore({
  fetch = globalThis.fetch,
  config = envConfig(),
  docStore = defaultStore,
  now = () => new Date().toISOString(),
  attachPhoto = defaultAttachPhoto,
} = {}){
  const authHeaders = extra => ({
    apikey: config.key,
    Authorization: 'Bearer ' + config.key,
    ...extra,
  });

  async function readBody(res){
    try { return await res.json(); } catch { return null; }
  }

  function requireConfig(){
    if (!config) throw httpError(503, 'Photo reviews are not configured on this server');
  }

  async function storageRequest(pathname, { method = 'POST', body } = {}){
    requireConfig();
    let res;
    try {
      res = await fetch(config.url + '/storage/v1/' + pathname, {
        method,
        headers: authHeaders(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch {
      throw httpError(503, 'Could not reach photo storage right now. Try again.');
    }
    const data = await readBody(res);
    if (!res.ok){
      const detail = data && (data.message || data.error || data.msg);
      throw httpError(res.status >= 500 ? 503 : (res.status || 502), detail || 'Photo storage request failed (' + res.status + ')');
    }
    return data;
  }

  function cleanPaths(userId, paths){
    const list = Array.isArray(paths) ? paths.map(p => String(p || '').trim()).filter(Boolean) : [];
    if (!list.length) throw httpError(400, 'Choose at least one photo.');
    if (list.length > MAX_PHOTOS) throw httpError(400, 'You can send at most ' + MAX_PHOTOS + ' photos at a time.');
    if (new Set(list).size !== list.length) throw httpError(400, 'Duplicate photos: the same file was added twice.');
    for (const p of list){
      const m = SAFE_PATH.exec(p);
      if (!m || m[1] !== String(userId)){
        throw httpError(400, 'Photos must be your own uploads.');
      }
    }
    return list;
  }

  async function ready(){ await docStore.ready(); }

  async function submit({ placeId, placeName, town, userId, paths } = {}){
    const place_id = String(placeId || '').trim();
    const place_name = String(placeName || '').trim();
    const user_id = String(userId || '').trim();
    if (!place_id) throw httpError(400, 'A place id is required.');
    if (!place_name) throw httpError(400, 'A place name is required.');
    if (!user_id) throw httpError(401, 'Sign in to add photos.');

    const clean = cleanPaths(user_id, paths);
    await ready();
    const doc = docStore.read();
    const existing = doc.submissions.find(s => s.status === 'pending' && s.user_id === user_id && s.place_id === place_id);
    if (existing){
      throw httpError(409, 'You already have photos waiting for review on this place.');
    }
    const row = {
      id: randomUUID(),
      place_id,
      place_name,
      town: String(town || '').trim(),
      user_id,
      paths: clean,
      status: 'pending',
      review_note: null,
      published: [],
      created_at: now(),
      reviewed_at: null,
    };
    doc.submissions.push(row);
    await docStore.write(doc);
    return { ...row };
  }

  async function listQueue(status = 'pending'){
    await ready();
    const wanted = ['pending', 'approved', 'rejected'].includes(status) ? status : 'pending';
    return docStore.read().submissions
      .filter(s => s.status === wanted)
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .map(s => ({ ...s, paths: s.paths.slice(), published: s.published.slice() }));
  }

  async function findRow(id){
    await ready();
    const row = docStore.read().submissions.find(s => s.id === String(id));
    if (!row) throw httpError(404, 'Photo submission not found: ' + id);
    return row;
  }

  /** A short-lived link for a photo that is still private. */
  async function photoUrl(id, index = 0){
    const row = await findRow(id);
    const key = row.paths[Number(index) || 0];
    if (!key) throw httpError(404, 'This submission has no photo at that position.');
    const data = await storageRequest('object/sign/' + PRIVATE_BUCKET + '/' + key, {
      method: 'POST',
      body: { expiresIn: SIGNED_URL_SECONDS },
    });
    const signed = data && data.signedURL;
    if (!signed) throw httpError(503, 'Could not sign the photo URL');
    return signed.startsWith('http') ? signed : config.url + '/storage/v1' + signed;
  }

  async function approve(id){
    const row = await findRow(id);
    if (row.status !== 'pending'){
      throw httpError(409, 'This photo submission was already reviewed.');
    }
    requireConfig();
    const urls = [];
    for (const key of row.paths){
      await storageRequest('object/copy', {
        method: 'POST',
        body: {
          bucketId: PRIVATE_BUCKET,
          sourceKey: key,
          destinationBucket: PUBLIC_BUCKET,
          destinationKey: key,
        },
      });
      urls.push(config.url + '/storage/v1/object/public/' + PUBLIC_BUCKET + '/' + key);
    }
    // Attach before marking approved: a failed attach leaves the row pending so
    // the editor can retry instead of a row that claims photos went live.
    await attachPhoto(row.place_id, urls);
    row.status = 'approved';
    row.published = urls;
    row.reviewed_at = now();
    row.review_note = null;
    await docStore.write(docStore.read());
    return { ...row, paths: row.paths.slice(), published: urls.slice() };
  }

  async function reject(id, note){
    const reason = String(note || '').trim();
    if (reason.length < NOTE_MIN || reason.length > NOTE_MAX){
      throw httpError(400, 'A rejection needs a reason (' + NOTE_MIN + '-' + NOTE_MAX + ' characters).');
    }
    const row = await findRow(id);
    if (row.status !== 'pending'){
      throw httpError(409, 'This photo submission was already reviewed.');
    }
    requireConfig();
    for (const key of row.paths){
      try {
        await storageRequest('object/' + PRIVATE_BUCKET + '/' + key, { method: 'DELETE' });
      } catch { /* a stray private object is not worth blocking the review */ }
    }
    row.status = 'rejected';
    row.review_note = reason;
    row.reviewed_at = now();
    await docStore.write(docStore.read());
    return { ...row, paths: row.paths.slice(), published: [] };
  }

  /** The traveller's own latest submission for one place, for the pending pill. */
  async function mine(userId, placeId){
    await ready();
    const row = docStore.read().submissions
      .filter(s => s.user_id === String(userId) && s.place_id === String(placeId))
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))[0];
    if (!row) return null;
    return { id: row.id, status: row.status, paths: row.paths.slice(), review_note: row.review_note || null };
  }

  async function pendingCount(){
    await ready();
    return docStore.read().submissions.filter(s => s.status === 'pending').length;
  }

  return { submit, listQueue, approve, reject, mine, pendingCount, photoUrl, ready };
}

const singleton = createStore();

module.exports = {
  PRIVATE_BUCKET,
  PUBLIC_BUCKET,
  MAX_PHOTOS,
  NOTE_MIN,
  NOTE_MAX,
  normalizeDoc,
  createStore,
  defaultAttachPhoto,
  submit: (...args) => singleton.submit(...args),
  listQueue: (...args) => singleton.listQueue(...args),
  approve: (...args) => singleton.approve(...args),
  reject: (...args) => singleton.reject(...args),
  mine: (...args) => singleton.mine(...args),
  pendingCount: (...args) => singleton.pendingCount(...args),
  photoUrl: (...args) => singleton.photoUrl(...args),
  ready: (...args) => singleton.ready(...args),
  _file: dataFile,
};
