// The traveller's Supabase session is what proves who uploaded a photo.
// The API asks Supabase Auth, never the request body.
const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyUser, bearerToken, createRequireTraveller } = require('../travellerAuth.js');

const CONFIG = { url: 'https://proj.supabase.co', key: 'anon-key' };

test('a valid session token resolves to the Supabase user', async () => {
  let seen = null;
  const user = await verifyUser('good-token', {
    config: CONFIG,
    fetch: async (url, init) => {
      seen = { url, headers: init.headers };
      return { ok: true, status: 200, json: async () => ({ id: 'u1', email: 'qa@example.com' }) };
    },
  });

  assert.equal(user.id, 'u1');
  assert.equal(seen.url, CONFIG.url + '/auth/v1/user');
  assert.equal(seen.headers.apikey, CONFIG.key);
  assert.equal(seen.headers.Authorization, 'Bearer good-token');
});

test('a missing token is a 401 without calling Supabase', async () => {
  let called = false;
  await assert.rejects(
    () => verifyUser('', { config: CONFIG, fetch: async () => { called = true; return { ok: true }; } }),
    e => e.status === 401,
  );
  assert.equal(called, false);
});

test('Supabase rejecting the token is a 401, and a missing config is a 503', async () => {
  await assert.rejects(
    () => verifyUser('expired', { config: CONFIG, fetch: async () => ({ ok: false, status: 401, json: async () => ({ msg: 'invalid' }) }) }),
    e => e.status === 401,
  );
  await assert.rejects(
    () => verifyUser('token', { config: null }),
    e => e.status === 503,
  );
});

test('bearerToken reads the Authorization header and ignores other schemes', () => {
  assert.equal(bearerToken({ headers: { authorization: 'Bearer abc' } }), 'abc');
  assert.equal(bearerToken({ headers: { Authorization: 'bearer abc' } }), 'abc');
  assert.equal(bearerToken({ headers: { authorization: 'Basic abc' } }), '');
  assert.equal(bearerToken({ headers: {} }), '');
});

test('the middleware attaches the user and refuses a bad session', async () => {
  const requireTraveller = createRequireTraveller({
    verify: async token => {
      if (token !== 'good') { const e = new Error('Sign in to continue'); e.status = 401; throw e; }
      return { id: 'u1' };
    },
  });

  let passed = null;
  await requireTraveller({ headers: { authorization: 'Bearer good' } }, {}, err => { passed = err || 'next'; });
  assert.equal(passed, 'next');

  const res = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  await requireTraveller({ headers: { authorization: 'Bearer bad' } }, res, () => {});
  assert.equal(res.statusCode, 401);
  assert.match(res.body.error, /sign in/i);
});
