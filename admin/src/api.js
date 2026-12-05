/**
 * Separate-domain admin API client. Token is typed in once and kept in
 * sessionStorage with an in-memory fallback (never baked into the bundle, never logged).
 *
 * Deployed as its own domain (e.g. admin.lakbai.example) in production,
 * so the API base comes from VITE_API_URL. Local dev uses the Vite proxy.
 */
const TOKEN_KEY = 'lakbai.admin.token';
const RAW_API_URL = String(import.meta.env?.VITE_API_URL || '').trim();
const API_BASE = RAW_API_URL.replace(/\/+$/, '').replace(/\/api$/i, '');

let memoryToken = '';
let unauthorizedCallback = null;

export function onUnauthorized(fn) {
  unauthorizedCallback = typeof fn === 'function' ? fn : null;
  return () => {
    if (unauthorizedCallback === fn) unauthorizedCallback = null;
  };
}

export function getToken() {
  try {
    const stored = sessionStorage.getItem(TOKEN_KEY);
    if (stored) {
      memoryToken = stored;
      return stored;
    }
  } catch { /* storage blocked */ }
  return memoryToken;
}

export function setToken(tok) {
  const value = tok ? String(tok) : '';
  memoryToken = value;
  try {
    if (value) sessionStorage.setItem(TOKEN_KEY, value);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch { /* private window or blocked storage */ }
}

export function clearToken() {
  setToken('');
}

async function req(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...opts.headers };
  const tok = getToken();
  if (tok) headers['x-admin-token'] = tok;

  let r;
  try {
    r = await fetch(API_BASE + path, { cache: 'no-store', ...opts, headers });
  } catch (err) {
    const target = API_BASE || 'the API server';
    const e = new Error(
      `Could not reach ${target}. Check VITE_API_URL, server availability, and CORS (ALLOWED_ORIGINS / ADMIN_ORIGIN).`
    );
    e.cause = err;
    throw e;
  }

  const contentType = (r.headers?.get?.('content-type') || '').toLowerCase();
  const isJson = contentType.includes('application/json');

  let body = null;
  if (isJson) {
    try {
      body = await r.json();
    } catch {
      if (r.ok) {
        const e = new Error(
          API_BASE
            ? `Invalid JSON response from admin API (${API_BASE}). Check VITE_API_URL.`
            : 'Invalid JSON response from admin API. Check VITE_API_URL.'
        );
        e.status = r.status;
        throw e;
      }
      body = {};
    }
  } else if (r.ok) {
    const e = new Error(
      API_BASE
        ? `Expected JSON from admin API (${API_BASE}) but received a non-JSON response. Check VITE_API_URL.`
        : 'Admin API URL is not configured (VITE_API_URL is empty) and the server returned a non-JSON response. Set VITE_API_URL to your Lakbai API origin.'
    );
    e.status = r.status;
    throw e;
  } else {
    body = await r.json().catch(() => ({}));
  }

  if (!r.ok) {
    if (r.status === 401) {
      clearToken();
      if (unauthorizedCallback) unauthorizedCallback();
    }
    let msg = body && body.error;
    if (!msg) {
      if (r.status === 403) {
        msg = 'Request blocked (403). Check CORS ALLOWED_ORIGINS / ADMIN_ORIGIN on the API server.';
      } else if (!isJson && r.status === 404) {
        msg = API_BASE
          ? `Admin API endpoint not found (404) at ${API_BASE}. Check VITE_API_URL.`
          : 'Admin API endpoint not found (404). Set VITE_API_URL to your Lakbai API origin.';
      } else {
        msg = 'Request failed: ' + r.status;
      }
    }
    const e = new Error(msg);
    e.status = r.status;
    throw e;
  }

  if (!body || typeof body !== 'object') {
    const e = new Error('Unexpected empty response from admin API.');
    e.status = r.status;
    throw e;
  }

  return body;
}

export const api = {
  list: () => req('/api/admin/spots'),
  create: (data) => req('/api/admin/spots', { method: 'POST', body: JSON.stringify(data) }),
  update: (id, data) => req(`/api/admin/spots/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(data) }),
  remove: (id) => req(`/api/admin/spots/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  findPhoto: (payload) => req('/api/admin/photos/find', { method: 'POST', body: JSON.stringify(payload) }),
  places: () => req('/api/admin/places'),
  setPhotos: (id, photos) => req(`/api/admin/places/${encodeURIComponent(id)}/photos`, { method: 'PUT', body: JSON.stringify({ photos }) }),
  removePlace: (id) => req(`/api/admin/places/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  // Festivals: curated base + admin additions/edits/deletions.
  festivals: () => req('/api/admin/festivals'),
  createFestival: (data) => req('/api/admin/festivals', { method: 'POST', body: JSON.stringify(data) }),
  updateFestival: (id, data) => req(`/api/admin/festivals/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(data) }),
  removeFestival: (id) => req(`/api/admin/festivals/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  // Community submissions: a traveller's pending place, reviewed here. Approve
  // makes it a pin; reject needs a short reason the traveller will read.
  listSubmissions: (status = 'pending') => req('/api/admin/submissions?status=' + encodeURIComponent(status)),
  approveSubmission: (id) => req(`/api/admin/submissions/${encodeURIComponent(id)}/approve`, { method: 'POST' }),
  rejectSubmission: (id, note) => req(`/api/admin/submissions/${encodeURIComponent(id)}/reject`, { method: 'POST', body: JSON.stringify({ note }) }),
  submissionPhoto: (id) => req(`/api/admin/submissions/${encodeURIComponent(id)}/photo`),
  // Traveller photos added to a place that had none. Previews are signed, so a
  // pending photo stays private until it is approved here.
  listPhotoReviews: (status = 'pending') => req('/api/admin/place-photos?status=' + encodeURIComponent(status)),
  approvePhotoReview: (id) => req(`/api/admin/place-photos/${encodeURIComponent(id)}/approve`, { method: 'POST' }),
  rejectPhotoReview: (id, note) => req(`/api/admin/place-photos/${encodeURIComponent(id)}/reject`, { method: 'POST', body: JSON.stringify({ note }) }),
  photoReviewPhoto: (id, index = 0) => req(`/api/admin/place-photos/${encodeURIComponent(id)}/photo?i=${encodeURIComponent(index)}`),
};
