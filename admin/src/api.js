/**
 * Separate-domain admin API client. Token is typed in once and kept in
 * sessionStorage with an in-memory fallback (never baked into the bundle, never logged).
 *
 * Deployed as its own domain (e.g. admin.lakbai.example) in production,
 * so the API base comes from VITE_API_URL. Local dev uses the Vite proxy.
 */
const TOKEN_KEY = 'lakbai.admin.token';
const API_BASE = (import.meta.env?.VITE_API_URL || '').replace(/\/$/, '');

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
  const r = await fetch(API_BASE + path, { ...opts, headers });
  const contentType = (r.headers?.get?.('content-type') || '').toLowerCase();
  const isJson = contentType.includes('application/json');

  let body = null;
  if (isJson) {
    try {
      body = await r.json();
    } catch {
      if (r.ok) {
        const e = new Error('Invalid JSON response from admin API. Check VITE_API_URL.');
        e.status = r.status;
        throw e;
      }
      body = {};
    }
  } else if (r.ok) {
    const e = new Error('Expected JSON from admin API but received a non-JSON response. Check VITE_API_URL.');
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
    const e = new Error((body && body.error) || ('Request failed: ' + r.status));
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
  // Community submissions: a traveller's pending place, reviewed here. Approve
  // makes it a pin; reject needs a short reason the traveller will read.
  listSubmissions: (status = 'pending') => req('/api/admin/submissions?status=' + encodeURIComponent(status)),
  approveSubmission: (id) => req(`/api/admin/submissions/${encodeURIComponent(id)}/approve`, { method: 'POST' }),
  rejectSubmission: (id, note) => req(`/api/admin/submissions/${encodeURIComponent(id)}/reject`, { method: 'POST', body: JSON.stringify({ note }) }),
  submissionPhoto: (id) => req(`/api/admin/submissions/${encodeURIComponent(id)}/photo`),
};
