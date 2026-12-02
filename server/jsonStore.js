// Admin documents that must survive a redeploy.
//
// Render's free web service has no persistent disk: anything written to the
// container at runtime is gone on the next deploy or restart. Admin edits
// (spots, restaurant photos) and the Wikimedia photo cache are therefore
// stored as rows in Supabase `admin_documents` in production, and in the
// original JSON file for local dev and tests.
//
// Reads stay synchronous: the document is held in memory (Supabase) or read
// from the file. Writes are awaited so an admin save cannot report success
// before it has actually been persisted.
//
// Enable the Supabase backend with LAKBAI_STORE=supabase. On Render it is
// selected automatically when SUPABASE_URL and SUPABASE_SERVICE_KEY exist;
// LAKBAI_STORE=file overrides that. Local dev and tests stay on the file, so a
// local .env that happens to contain the project's Supabase keys does not turn
// the test suite into a network client.
const fs = require('fs');
const path = require('path');

const TABLE = 'admin_documents';
const FETCH_TIMEOUT_MS = 8000;

function supabaseConfig(env){
  const url = String(env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = String(env.SUPABASE_SERVICE_KEY || '').trim();
  return url && key ? { url, key } : null;
}

/**
 * Which backend a store uses.
 *
 * `LAKBAI_STORE=supabase` is the explicit switch; `file` forces the JSON file.
 * On Render the Supabase backend is selected automatically when the service key
 * is present — that is the whole point of the fix, and it must not depend on a
 * blueprint env var having been synced. Local dev and the test runner stay on
 * the file backend even when the .env happens to contain Supabase keys.
 */
function usesSupabase(env){
  const mode = String(env.LAKBAI_STORE || '').trim().toLowerCase();
  if (mode === 'file') return false;
  if (mode === 'supabase') return true;
  const onRender = env.RENDER === 'true' || Boolean(env.RENDER_SERVICE_ID) || Boolean(env.RENDER_SERVICE_NAME);
  return onRender && Boolean(supabaseConfig(env));
}

function storeError(status, message){
  const e = new Error(message);
  e.status = status;
  return e;
}

async function errorSnippet(r){
  try {
    if (r && typeof r.text === 'function'){
      const txt = String(await r.text() || '').replace(/\s+/g, ' ').trim();
      if (txt) return txt.slice(0, 200);
    }
  } catch { /* ignore body read error */ }
  return '';
}

/**
 * @param {object} opts
 * @param {string} opts.name        document name (`admin_documents.name`)
 * @param {string|(()=>string)} opts.file JSON file (or resolver) used without Supabase
 * @param {object|function} [opts.defaults] empty document
 * @param {(doc:any)=>any} [opts.normalize] shape/validate a stored document
 * @param {NodeJS.ProcessEnv} [opts.env]
 * @param {Function} [opts.fetchImpl]
 */
function createJsonStore(opts = {}){
  const env = opts.env || process.env;
  const name = opts.name;
  const fileOpt = opts.file;
  const normalize = opts.normalize || (doc => doc);
  const defaults = opts.defaults === undefined ? {} : opts.defaults;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;

  let memory = null;
  let hydratedKey = null;
  let hydration = null;
  let pending = Promise.resolve();

  const clone = v => JSON.parse(JSON.stringify(v));
  const blank = () => normalize(typeof defaults === 'function' ? defaults() : clone(defaults));
  const resolveFile = () => (typeof fileOpt === 'function' ? fileOpt() : fileOpt);

  function currentBackend(){
    return usesSupabase(env) ? 'supabase' : 'file';
  }

  function requireSupabaseConfig(){
    const cfg = supabaseConfig(env);
    if (!cfg) {
      throw storeError(503, 'Supabase store is enabled (LAKBAI_STORE=supabase), but SUPABASE_URL or SUPABASE_SERVICE_KEY is missing.');
    }
    return cfg;
  }

  function configKey(cfg){
    return cfg ? `${cfg.url}|${cfg.key}` : '';
  }

  function isHydrated(){
    if (currentBackend() === 'file') return true;
    const cfg = supabaseConfig(env);
    return Boolean(cfg) && hydratedKey === configKey(cfg);
  }

  function readFileDoc(){
    const target = resolveFile();
    if (!target) return blank();
    try { return normalize(JSON.parse(fs.readFileSync(target, 'utf8'))); }
    catch { return blank(); }
  }

  function writeFileDoc(doc){
    const target = resolveFile();
    if (!target) throw storeError(500, 'Admin store file path is not configured.');
    const dir = path.dirname(target);
    fs.mkdirSync(dir, { recursive: true });
    // Write then rename: a crash mid-write leaves the old document intact
    // instead of a truncated JSON file the next boot reads as empty.
    const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, target);
  }

  function headers(cfg, withBody){
    return {
      apikey: cfg.key,
      Authorization: 'Bearer ' + cfg.key,
      ...(withBody ? { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' } : {}),
    };
  }

  async function loadRemote(cfg){
    const url = `${cfg.url}/rest/v1/${TABLE}?name=eq.${encodeURIComponent(name)}&select=doc`;
    const r = await fetchImpl(url, {
      headers: headers(cfg, false),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!r.ok){
      const detail = await errorSnippet(r);
      throw storeError(503, `Admin store unavailable (HTTP ${r.status}). Has migration 0006 been applied?${detail ? ' ' + detail : ''}`);
    }
    const rows = await r.json();
    if (rows && rows[0]) return normalize(rows[0].doc);
    // First boot after switching backends: seed from the JSON file that shipped
    // with this deploy (e.g. the committed photo cache). An admin save then
    // persists it to Supabase like any other write.
    return readFileDoc();
  }

  async function saveRemote(cfg, doc){
    const url = `${cfg.url}/rest/v1/${TABLE}?on_conflict=name`;
    const r = await fetchImpl(url, {
      method: 'POST',
      headers: headers(cfg, true),
      body: JSON.stringify({ name, doc }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!r.ok){
      const detail = await errorSnippet(r);
      throw storeError(503, `Could not save admin changes (HTTP ${r.status}).${detail ? ' ' + detail : ''}`);
    }
  }

  /** Load the remote document once. Safe to call from every route. */
  function ready(){
    if (currentBackend() === 'file') return Promise.resolve();
    const cfg = requireSupabaseConfig();
    const key = configKey(cfg);
    if (hydratedKey === key) return Promise.resolve();
    if (hydration && hydration.key === key) return hydration.promise;
    const promise = loadRemote(cfg)
      .then(doc => {
        memory = clone(doc);
        hydratedKey = key;
      })
      .catch(err => {
        if (hydration && hydration.promise === promise) hydration = null;
        throw err;
      });
    hydration = { key, promise };
    return promise;
  }

  function read(){
    // The file backend keeps its old read-per-call behaviour, which is what the
    // tests (and a hand-edited file) rely on.
    if (currentBackend() === 'file') return clone(readFileDoc());
    return clone(memory || blank());
  }

  async function write(doc){
    const clean = clone(normalize(doc));
    if (currentBackend() === 'file'){
      writeFileDoc(clean);
      memory = clean;
      return clone(clean);
    }
    const cfg = requireSupabaseConfig();
    // Never overwrite a remote document we have not read: if hydration failed,
    // saving the defaults would destroy the admin's data.
    await ready();
    // Serialise writes so two quick saves cannot land out of order, and only
    // update in-memory state after the remote save succeeds.
    const next = pending.catch(() => {}).then(async () => {
      await saveRemote(cfg, clean);
      memory = clean;
    });
    pending = next;
    await next;
    return clone(clean);
  }

  return {
    name,
    get file(){ return resolveFile(); },
    get backend(){ return currentBackend(); },
    read,
    write,
    ready,
    get hydrated(){ return isHydrated(); },
  };
}

module.exports = { createJsonStore, TABLE };
