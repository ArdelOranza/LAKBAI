import { supabase } from './supabaseClient.js';
import { peekOutbox, removeById, removeQueuedFavDelete, queueReview, queueFavDelete, stripForInsert } from './outbox.js';
import { submissionRow } from './placeSubmission.js';
import { photoStoragePath } from './placePhotos.js';
import { apiUrl } from './apiBase.js';

function errorMessage(err){
  if (typeof err === 'string') return err;
  if (err && typeof err.message === 'string') return err.message;
  return String(err || 'Unknown error');
}

function isPermanentOutboxError(error){
  if (!error || typeof error !== 'object') return false;
  const status = Number(error.status ?? error.statusCode);
  if (status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429) return true;
  const code = String(error.code || '');
  if (/^(22|23)[0-9A-Z]{3}$|^42501$/i.test(code)) return true;
  if (/^PGRST(1|2)\d{2}$/i.test(code)) return true;
  return false;
}

export async function saveFavorite(user, place){
  if (!supabase || !user) return { error: 'login required' };
  try {
    const res = await supabase.from('favorites').upsert(
      { user_id: user.id, place_id: place.id, name: place.name, lng: place.lng, lat: place.lat, photo: place.photo || null, categories: Array.isArray(place.categories) ? place.categories : [] },
      { onConflict: 'user_id,place_id' }
    );
    if (res && res.error) return { ...res, error: errorMessage(res.error) };
    removeQueuedFavDelete(user, place.id);
    return res || {};
  } catch (e) {
    return { error: errorMessage(e) };
  }
}
export async function listFavorites(user){
  if (!supabase || !user) return { data: [], error: 'login required' };
  return supabase.from('favorites').select('id,place_id,name,lng,lat,photo,categories,created_at').eq('user_id', user.id).order('created_at', { ascending: false });
}
export async function postReview(user, place, score, text){
  const row = { place_id: place.id, place_name: place.name, score, text };
  if (!supabase || !user) return { error: 'login required' };
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    queueReview(user, row);
    return { queued: true };
  }
  try {
    const { error } = await supabase.from('reviews').insert({ ...row, user_id: user.id });
    if (error) {
      if (isPermanentOutboxError(error)) return { queued: false, error: errorMessage(error) };
      queueReview(user, row);
      return { queued: true, error: errorMessage(error) };
    }
    try { await flushOutbox(user); } catch { /* keep queue */ }
    return { queued: false };
  } catch (e) {
    if (isPermanentOutboxError(e)) return { queued: false, error: errorMessage(e) };
    queueReview(user, row);
    return { queued: true, error: errorMessage(e) };
  }
}
export async function removeFavorite(user, placeId){
  if (!supabase || !user) return { error: 'login required' };
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    queueFavDelete(user, placeId);
    return { queued: true };
  }
  try {
    const { error } = await supabase.from('favorites').delete().eq('user_id', user.id).eq('place_id', placeId);
    if (error) {
      if (isPermanentOutboxError(error)) return { queued: false, error: errorMessage(error) };
      queueFavDelete(user, placeId);
      return { queued: true, error: errorMessage(error) };
    }
    try { await flushOutbox(user); } catch { /* keep queue */ }
    return { queued: false };
  } catch (e) {
    if (isPermanentOutboxError(e)) return { queued: false, error: errorMessage(e) };
    queueFavDelete(user, placeId);
    return { queued: true, error: errorMessage(e) };
  }
}
// One drain per user at a time. Panels and Saved both flush on mount/online,
// and a post can flush too: without this lock two runs peek the same queue and
// one entry is written twice while the next is removed unsynced.
const draining = new Map();
export function flushOutbox(user){
  if (!supabase || !user) return Promise.resolve();
  const key = String(user.id || 'anonymous');
  const running = draining.get(key);
  if (running) return running;
  const run = drainOutbox(user).finally(() => draining.delete(key));
  draining.set(key, run);
  return run;
}
async function drainOutbox(user){
  // Peek-then-remove: pop an entry after its write succeeds, or drop it on
  // permanent 4xx/constraint errors so one bad entry cannot block the queue.
  // Transient/network/5xx errors stop draining and retry later in order.
  while (true) {
    const box = peekOutbox(user);
    if (!box.length) return;
    const r = box[0];
    let error;
    try {
      if (r.kind === 'favdelete') {
        ({ error } = await supabase.from('favorites').delete().eq('user_id', user.id).eq('place_id', r.placeId));
      } else {
        ({ error } = await supabase.from('reviews').insert({ ...stripForInsert(r), user_id: user.id }));
      }
    } catch {
      return;
    }
    if (error) {
      if (isPermanentOutboxError(error)) {
        removeById(user, r.id);
        continue;
      }
      return;
    }
    removeById(user, r.id);
  }
}
const plansKeyFor = user => `lakbai-plans:${user?.id || 'guest'}`;
function newLocalPlanId(){
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return 'local-' + c.randomUUID();
  return 'local-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}
function readLocalPlans(user){
  try { const v = JSON.parse(localStorage.getItem(plansKeyFor(user)) || '[]'); return Array.isArray(v) ? v : []; }
  catch { return []; }
}
function writeLocalPlans(user, rows){
  try { localStorage.setItem(plansKeyFor(user), JSON.stringify(rows)); } catch { /* full storage: cloud row only */ }
}
function sortPlansDesc(rows){
  return [...rows].sort((a, b) => {
    const ta = a?.created_at ? Date.parse(a.created_at) : 0;
    const tb = b?.created_at ? Date.parse(b.created_at) : 0;
    return (Number.isNaN(tb) ? 0 : tb) - (Number.isNaN(ta) ? 0 : ta);
  });
}
export function clearLocalPlans(user){
  try { localStorage.removeItem(plansKeyFor(user)); } catch { /* ignore */ }
}
export async function listPlans(user){
  const local = readLocalPlans(user);
  if (!supabase || !user) return { data: sortPlansDesc(local) };
  const { data, error } = await supabase.from('plans').select('*').eq('user_id', user.id).order('created_at', { ascending: false });
  if (error) return { data: sortPlansDesc(local), error: errorMessage(error) };
  // Merge: offline-saved local plans must not vanish when logged in. Dedupe by
  // id so a plan saved to both places appears once (remote wins on conflict).
  const byId = new Map();
  for (const r of local) if (r && r.id) byId.set(r.id, r);
  for (const r of (data || [])) if (r && r.id) byId.set(r.id, r);
  return { data: sortPlansDesc([...byId.values()]) };
}
export async function savePlan(user, plan){
  const id = plan.id || newLocalPlanId();
  const localRow = { id, title: plan.title, schedule: plan.schedule, starts_at: plan.starts_at || null, created_at: new Date().toISOString() };
  const existing = readLocalPlans(user);
  // Dedupe: re-saving the same plan updates its local row instead of
  // prepending a second copy.
  const next = existing.some(r => r && r.id === id)
    ? existing.map(r => (r && r.id === id ? localRow : r))
    : [localRow, ...existing];
  writeLocalPlans(user, next);
  if (!supabase || !user) return { data: localRow, local: true };
  // A plan that already has a cloud id updates its row; anything else inserts.
  const cloudId = plan.id && !String(plan.id).startsWith('local-') ? plan.id : null;
  try {
    if (cloudId){
      const { data, error } = await supabase.from('plans')
        .update({ title: plan.title, schedule: plan.schedule, starts_at: plan.starts_at || null })
        .eq('id', cloudId).eq('user_id', user.id).select().single();
      if (error) return { data: { id: cloudId }, queued: false, local: true, error: errorMessage(error) };
      return { data: data || { id: cloudId }, local: false };
    }
    const { data, error } = await supabase.from('plans').insert({ user_id: user.id, title: plan.title, schedule: plan.schedule, starts_at: plan.starts_at || null }).select().single();
    if (error) return { data: localRow, queued: false, local: true, error: errorMessage(error) };
    // The cloud id is the canonical one; sync the local row to it so the next
    // save updates instead of duplicating, and listPlans dedupes cleanly.
    if (data && data.id && data.id !== id){
      writeLocalPlans(user, readLocalPlans(user).map(r => (r && r.id === id ? { ...localRow, id: data.id } : r)));
    }
    return { data, local: false };
  } catch (e) {
    return { data: localRow, queued: false, local: true, error: errorMessage(e) };
  }
}
export async function deletePlan(user, id){
  if (!id) return { error: 'missing plan id' };
  const isLocal = String(id).startsWith('local-');
  if (!isLocal && supabase && user){
    try {
      const { error } = await supabase.from('plans').delete().eq('id', id).eq('user_id', user.id);
      if (error) return { error: errorMessage(error) };
    } catch (e) {
      return { error: errorMessage(e) };
    }
  }
  writeLocalPlans(user, readLocalPlans(user).filter(r => r && r.id !== id));
  return {};
}
export async function logSearch(user, query){
  if (!supabase || !user || !query) return;
  await supabase.from('searches').insert({ user_id: user.id, query });
}
export async function listHistory(user){
  if (!supabase || !user) return [];
  const { data } = await supabase.from('searches').select('query,created_at').eq('user_id', user.id).order('created_at', { ascending: false }).limit(20);
  return data || [];
}
export function localReviews(placeId){
  try { const v = JSON.parse(localStorage.getItem('lakbai-reviews:' + placeId) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}
export async function listPlaceReviews(placeIdOrName, fallbackName){
  if (!supabase) return [];
  let placeId = null;
  let placeName = fallbackName || null;
  if (placeIdOrName && typeof placeIdOrName === 'object') {
    placeId = placeIdOrName.id || placeIdOrName.place_id || null;
    placeName = placeIdOrName.name || placeIdOrName.place_name || placeName;
  } else if (typeof placeIdOrName === 'string' && placeIdOrName) {
    if (fallbackName) {
      placeId = placeIdOrName;
    } else if (!/\s/.test(placeIdOrName)) {
      placeId = placeIdOrName;
      placeName = placeIdOrName;
    } else {
      placeName = placeIdOrName;
    }
  }
  if (placeId) {
    const { data } = await supabase.from('reviews').select('*').eq('place_id', placeId).order('created_at', { ascending: false });
    if (data && data.length) return data;
  }
  if (placeName) {
    const { data } = await supabase.from('reviews').select('*').eq('place_name', placeName).order('created_at', { ascending: false });
    return data || [];
  }
  return [];
}
export async function listMyReviews(user){
  if (!supabase || !user) return [];
  const { data } = await supabase.from('reviews').select('*').eq('user_id', user.id).order('created_at', { ascending: false });
  return data || [];
}
export async function updateReview(user, id, { score, text }){
  if (!supabase || !user) return { error: 'login required' };
  const { error } = await supabase.from('reviews').update({ score, text }).eq('id', id).eq('user_id', user.id);
  return error ? { error: errorMessage(error) } : {};
}
export async function deleteReview(user, id){
  if (!supabase || !user) return { error: 'login required' };
  const { error } = await supabase.from('reviews').delete().eq('id', id).eq('user_id', user.id);
  return error ? { error: errorMessage(error) } : {};
}
export async function saveProfile(user, { display_name, phone, avatar_url }){
  if (!user) return { error: 'login required' };
  const cleanName = display_name ? String(display_name).trim() : null;
  const cleanPhone = phone ? String(phone).trim() : null;
  const hasAvatar = avatar_url !== undefined;
  const cleanAvatar = hasAvatar ? (avatar_url ? String(avatar_url) : null) : undefined;
  try {
    const key = `lakbai.profile:${user.id}`;
    const prev = JSON.parse(localStorage.getItem(key) || '{}') || {};
    const next = {
      ...prev,
      display_name: cleanName,
      phone: cleanPhone,
      ...(hasAvatar ? { avatar_url: cleanAvatar } : {}),
    };
    localStorage.setItem(key, JSON.stringify(next));
  } catch { /* storage blocked */ }
  if (!supabase) return {};
  let dbErr = null;
  try {
    const { error } = await supabase.from('profiles').upsert({ id: user.id, display_name: cleanName, phone: cleanPhone });
    if (error) dbErr = error;
  } catch (e) { dbErr = e; }
  let metaErr = null;
  try {
    const data = { display_name: cleanName, phone: cleanPhone, ...(hasAvatar ? { avatar_url: cleanAvatar } : {}) };
    if (typeof supabase.auth?.updateUser === 'function') {
      const { error } = await supabase.auth.updateUser({ data });
      if (error) metaErr = error;
    }
  } catch (e) { metaErr = e; }
  if (dbErr && metaErr) return { error: errorMessage(dbErr) };
  return {};
}

/**
 * A place the traveller says is missing. The row lands `pending` (the column
 * default) and stays invisible until an editor approves it, so this only ever
 * writes the traveller's own submission.
 */
export async function submitPlace(user, draft){
  if (!supabase || !user) return { error: 'login required' };
  const { data, error } = await supabase.from('place_submissions')
    .insert(submissionRow(user.id, draft)).select().single();
  if (error){
    // The unique index is per user + name + town: this exact submission exists.
    if (error.code === '23505') return { duplicate: true, error: 'You already submitted this place.' };
    return { error: errorMessage(error) };
  }
  return { data };
}

export async function listMySubmissions(user){
  if (!supabase || !user) return [];
  const { data, error } = await supabase.from('place_submissions')
    .select('id,name,town,barangay,categories,status,note,review_note,created_at')
    .eq('user_id', user.id).order('created_at', { ascending: false });
  if (error) throw new Error(errorMessage(error));
  return data || [];
}

/** Update-and-delete on a reviewed row would let a traveller rewrite history. */
export async function withdrawSubmission(user, id){
  if (!supabase || !user) return { error: 'login required' };
  const { data, error } = await supabase.from('place_submissions').delete()
    .eq('id', id).eq('user_id', user.id).eq('status', 'pending')
    .select('id');
  if (error) return { error: errorMessage(error) };
  if (Array.isArray(data) && data.length === 0) return { error: 'Submission can no longer be withdrawn.' };
  return {};
}

/**
 * The photo lives in the private bucket until an admin approves the row, so a
 * pending submission's picture is never publicly readable. `key` is generated
 * by the client (the row does not exist yet), so the object can be uploaded
 * before the row is inserted; it is namespaced to the traveller either way.
 */
export async function uploadSubmissionPhoto(user, key, file){
  if (!supabase || !user) return { error: 'login required' };
  const path = `${user.id}/${String(key).replace(/[^a-zA-Z0-9._-]/g, '')}.jpg`;
  const { error } = await supabase.storage.from('place-submissions').upload(path, file, { upsert: true, contentType: file?.type || 'image/jpeg' });
  return error ? { error: errorMessage(error) } : { path };
}

/**
 * A photo for an existing place, in the same private bucket and under the same
 * traveller folder as a place submission. The extension follows the real file
 * type so a PNG is not served as a JPEG.
 */
export async function uploadPlacePhoto(user, key, file){
  if (!supabase || !user) return { error: 'login required' };
  const path = photoStoragePath(user.id, key, file?.type);
  const { error } = await supabase.storage.from('place-submissions').upload(path, file, {
    upsert: true,
    contentType: file?.type || 'image/jpeg',
  });
  return error ? { error: errorMessage(error) } : { path };
}

/** The API verifies this token against Supabase; the client never names itself. */
async function sessionToken(){
  if (!supabase) return '';
  try {
    const { data } = await supabase.auth.getSession();
    return data?.session?.access_token || '';
  } catch { return ''; }
}

/**
 * Send the uploaded paths to the moderation queue. The row stays pending until
 * an admin approves it, so nothing is public yet.
 */
export async function submitPlacePhotos(user, place, paths){
  if (!supabase || !user) return { error: 'login required' };
  const token = await sessionToken();
  if (!token) return { error: 'Please sign in again to send photos.' };
  try {
    const r = await fetch(apiUrl('/api/place-photos'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({
        placeId: place?.id,
        placeName: place?.name,
        town: place?.town,
        paths: Array.isArray(paths) ? paths : [],
      }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) return { error: body.error || 'Could not send photos (' + r.status + ').' };
    return { data: body.submission };
  } catch {
    return { error: 'Could not reach the server. Try again when you are online.' };
  }
}

/** The traveller's latest photo submission for this place, or null. */
export async function listMyPlacePhotos(user, placeId){
  if (!supabase || !user || !placeId) return null;
  const token = await sessionToken();
  if (!token) return null;
  try {
    const r = await fetch(apiUrl('/api/place-photos/mine?placeId=' + encodeURIComponent(placeId)), {
      headers: { Authorization: 'Bearer ' + token },
    });
    if (!r.ok) return null;
    const body = await r.json().catch(() => ({}));
    return body.submission || null;
  } catch { return null; }
}
