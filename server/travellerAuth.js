// Who is asking to add a photo?
//
// The traveller app already holds a Supabase session. Those photos live in the
// traveller's own private folder, and the moderation queue has to name the
// uploader, so the server verifies the bearer token against Supabase Auth
// instead of trusting an id in the request body.
//
// A Supabase that is not configured is a server problem (503). A missing or
// rejected token is the caller's (401). Everything else in `server/` keeps
// working when this is unconfigured: only the photo routes call it.
const AUTH_TIMEOUT_MS = 8000;

function authConfig(env = process.env){
  const url = String(env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = String(env.SUPABASE_ANON_KEY || env.SUPABASE_SERVICE_KEY || '').trim();
  if (!url || !key) return null;
  return { url, key };
}

function httpError(status, message){
  const e = new Error(message);
  e.status = status;
  return e;
}

/** `Authorization: Bearer <token>` → the token, or '' when absent/wrong scheme. */
function bearerToken(req){
  const raw = String((req && req.headers && (req.headers.authorization || req.headers.Authorization)) || '');
  const m = /^Bearer\s+(\S+)$/i.exec(raw.trim());
  return m ? m[1] : '';
}

async function verifyUser(token, { fetch = globalThis.fetch, config = authConfig(), timeoutMs = AUTH_TIMEOUT_MS } = {}){
  if (!config) throw httpError(503, 'Photo reviews are not configured on this server');
  if (!token) throw httpError(401, 'Sign in to add photos');
  let res;
  try {
    res = await fetch(config.url + '/auth/v1/user', {
      headers: { apikey: config.key, Authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw httpError(503, 'Could not verify your session right now. Try again.');
  }
  if (!res.ok) throw httpError(401, 'Your session has expired. Sign in again to add photos.');
  let user;
  try { user = await res.json(); } catch { user = null; }
  if (!user || !user.id) throw httpError(401, 'Your session has expired. Sign in again to add photos.');
  return user;
}

/**
 * Express middleware. `verify` is injectable so route tests never touch a real
 * Supabase project.
 */
function createRequireTraveller({ verify = verifyUser } = {}){
  return async function requireTraveller(req, res, next){
    try {
      req.user = await verify(bearerToken(req));
      return next();
    } catch (e) {
      return res.status(e.status || 401).json({ error: e.message || 'Sign in to continue' });
    }
  };
}

const requireTraveller = createRequireTraveller();

module.exports = {
  authConfig,
  bearerToken,
  verifyUser,
  createRequireTraveller,
  requireTraveller,
};
