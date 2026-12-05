// Traveller-submitted photos for places that have none.
//
// The photo uploads to the private `place-submissions` bucket under the
// traveller's own folder. A row lands in the `place-photo-submissions` admin
// document (no new Postgres table, no new migration) and only an approval
// copies the object into the public bucket and attaches it to the place.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createStore, PRIVATE_BUCKET, PUBLIC_BUCKET, MAX_PHOTOS,
} = require('../placePhotoQueue.js');

const CONFIG = { url: 'https://proj.supabase.co', key: 'service-key' };

function memoryStore(doc = { submissions: [] }) {
  let current = JSON.parse(JSON.stringify(doc));
  return {
    read: () => current,
    write: async next => { current = JSON.parse(JSON.stringify(next)); },
    ready: async () => {},
  };
}

function storageFetch(seen = []) {
  return async (url, init = {}) => {
    seen.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (url.includes('/object/sign/')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ signedURL: '/object/sign/place-submissions/u1/a.jpg?token=t' }),
      };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
}

function makeStore(overrides = {}) {
  const seen = [];
  const attached = [];
  const store = createStore({
    config: CONFIG,
    fetch: storageFetch(seen),
    docStore: memoryStore(overrides.doc),
    now: () => '2026-12-05T10:00:00.000Z',
    attachPhoto: async (placeId, urls) => { attached.push({ placeId, urls }); },
  });
  return { store, seen, attached };
}

const ROW = {
  placeId: 'balingasay-river',
  placeName: 'Balingasay River',
  town: 'Bolinao',
  userId: 'u1',
  paths: ['u1/photo-1.jpg', 'u1/photo-2.png'],
};

test('submit stores a pending row and trims the fields', async () => {
  const { store } = makeStore();
  const submission = await store.submit(ROW);

  assert.equal(submission.status, 'pending');
  assert.equal(submission.place_id, 'balingasay-river');
  assert.equal(submission.user_id, 'u1');
  assert.deepEqual(submission.paths, ['u1/photo-1.jpg', 'u1/photo-2.png']);
  assert.equal(submission.created_at, '2026-12-05T10:00:00.000Z');

  const queue = await store.listQueue('pending');
  assert.equal(queue.length, 1);
  assert.equal(queue[0].id, submission.id);
});

test('submit refuses a photo path outside the traveller folder', async () => {
  const { store } = makeStore();
  await assert.rejects(
    () => store.submit({ ...ROW, paths: ['someone-else/photo-1.jpg'] }),
    /your own uploads/i,
  );
});

test('submit refuses more than three photos, duplicates, or no photos', async () => {
  const { store } = makeStore();
  await assert.rejects(() => store.submit({ ...ROW, paths: [] }), /at least one photo/i);
  await assert.rejects(
    () => store.submit({ ...ROW, paths: ['u1/a.jpg', 'u1/a.jpg'] }),
    /duplicate/i,
  );
  await assert.rejects(
    () => store.submit({ ...ROW, paths: ['u1/a.jpg', 'u1/b.jpg', 'u1/c.jpg', 'u1/d.jpg'] }),
    new RegExp(`at most ${MAX_PHOTOS}`, 'i'),
  );
});

test('a second pending submission for the same place is refused', async () => {
  const { store } = makeStore();
  await store.submit(ROW);
  await assert.rejects(() => store.submit(ROW), /already have photos waiting/i);
});

test('approve copies each photo to the public bucket and attaches it to the place', async () => {
  const { store, seen, attached } = makeStore();
  const submission = await store.submit(ROW);

  const approved = await store.approve(submission.id);

  const copies = seen.filter(c => c.url.endsWith('/storage/v1/object/copy'));
  assert.equal(copies.length, 2);
  assert.deepEqual(copies[0].body, {
    bucketId: PRIVATE_BUCKET,
    sourceKey: 'u1/photo-1.jpg',
    destinationBucket: PUBLIC_BUCKET,
    destinationKey: 'u1/photo-1.jpg',
  });

  assert.equal(attached.length, 1);
  assert.equal(attached[0].placeId, 'balingasay-river');
  assert.deepEqual(attached[0].urls, [
    CONFIG.url + '/storage/v1/object/public/place-photos/u1/photo-1.jpg',
    CONFIG.url + '/storage/v1/object/public/place-photos/u1/photo-2.png',
  ]);

  assert.equal(approved.status, 'approved');
  assert.deepEqual(approved.published, attached[0].urls);
  assert.equal(approved.reviewed_at, '2026-12-05T10:00:00.000Z');
});

test('approve is single-shot: a reviewed row cannot be approved twice', async () => {
  const { store } = makeStore();
  const submission = await store.submit(ROW);
  await store.approve(submission.id);
  await assert.rejects(() => store.approve(submission.id), /already (been )?reviewed|nothing to approve/i);
});

test('reject needs a reason, deletes the private objects, and records the note', async () => {
  const { store, seen } = makeStore();
  const submission = await store.submit(ROW);

  await assert.rejects(() => store.reject(submission.id, 'no'), /reason/i);

  const rejected = await store.reject(submission.id, 'This photo is not of the river.');
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.review_note, 'This photo is not of the river.');
  const deletes = seen.filter(c => c.method === 'DELETE');
  assert.equal(deletes.length, 2);
  assert.ok(deletes[0].url.includes('/storage/v1/object/place-submissions/u1/photo-1.jpg'));
});

test('mine reports the pending photos only for the same traveller and place', async () => {
  const { store } = makeStore();
  await store.submit(ROW);

  const mine = await store.mine('u1', 'balingasay-river');
  assert.equal(mine.status, 'pending');
  assert.deepEqual(mine.paths, ['u1/photo-1.jpg', 'u1/photo-2.png']);

  assert.equal(await store.mine('u2', 'balingasay-river'), null);
  assert.equal(await store.mine('u1', 'another-place'), null);
});

test('photoUrl signs a pending object without making it public', async () => {
  const { store, seen } = makeStore();
  const submission = await store.submit(ROW);

  const url = await store.photoUrl(submission.id, 1);
  assert.equal(url, CONFIG.url + '/storage/v1/object/sign/place-submissions/u1/a.jpg?token=t');
  const sign = seen.find(c => c.url.includes('/object/sign/'));
  assert.ok(sign.url.endsWith('/object/sign/' + PRIVATE_BUCKET + '/u1/photo-2.png'));
});
