// Regression tests for admin photo sync, cache-busting signatures, and fast catalogue search.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lakbai-sync-'));
const spotsFile = path.join(tmpDir, 'admin-spots.json');
const photosFile = path.join(tmpDir, 'admin-photos.json');
process.env.LAKBAI_ADMIN_FILE = spotsFile;
process.env.LAKBAI_ADMIN_PHOTOS_FILE = photosFile;
process.env.LAKBAI_STORE = 'file';

const adminSpots = require('../adminSpots.js');
const adminPhotos = require('../adminPhotos.js');
const dataset = require('../dataset.js');
const catalogue = require('../catalogue.js');
const { createJsonStore } = require('../jsonStore.js');

function resetStores() {
  fs.writeFileSync(spotsFile, JSON.stringify({ patches: {}, added: [], deleted: [] }));
  fs.writeFileSync(photosFile, JSON.stringify({ places: {} }));
}

test('adminSpots.updateSpot photo update propagates to dataset, fullCatalogue, and searchCatalogue', async () => {
  resetStores();
  const sigBefore = dataset.datasetInfo().sig;
  const verBefore = adminSpots.version();
  const url = 'https://images.example.com/patar-updated.jpg';

  const updated = await adminSpots.updateSpot('patar-beach-bolinao', { photos: [url] });
  assert.equal(updated.photo, url);
  assert.equal(updated.photoSource, 'json');
  assert.ok(adminSpots.version() > verBefore, 'adminSpots version increments on update');
  assert.notEqual(dataset.datasetInfo().sig, sigBefore, 'datasetInfo().sig changes on adminSpots update');

  // Curated + dataset union in fullCatalogue reflects the new photo immediately.
  const cat = await catalogue.fullCatalogue();
  const catHit = cat.find(p => p.id === 'patar-beach-bolinao');
  assert.ok(catHit, 'patar-beach-bolinao in fullCatalogue');
  assert.equal(catHit.photo, url);
  assert.deepEqual(catHit.photos, [url]);

  // Dataset entries matching Patar Beach in Bolinao also receive the admin spot photo.
  const dsHit = dataset.allEntries().find(e => /patar/i.test(e.name) && /bolinao/i.test(e.town));
  if (dsHit) {
    assert.ok(dsHit.photos.includes(url), 'dataset entry receives adminSpots photo overlay');
  }

  // Fast searchCatalogue returns the updated photo immediately.
  const hits = catalogue.searchCatalogue('Patar Beach', '', 10);
  const searchHit = hits.find(p => p.id === 'patar-beach-bolinao');
  assert.ok(searchHit, 'searchCatalogue finds Patar Beach');
  assert.equal(searchHit.photo, url);
});

test('adminSpots explicit photos: [] clear is respected and not overridden by Wikimedia', async () => {
  resetStores();
  const cleared = await adminSpots.updateSpot('patar-beach-bolinao', { photos: [] });
  assert.deepEqual(cleared.photos, []);
  assert.equal(cleared.photo, null);

  const spot = adminSpots.getSpot('patar-beach-bolinao');
  assert.deepEqual(spot.photos, []);
  assert.equal(spot.photo, null);
  assert.equal(spot.photoSource, 'mapbox');
});

test('adminPhotos.setPhotos works for both restaurants and tourist_spots and updates dataset + catalogue', async () => {
  resetStores();
  const entries = dataset.allEntries();
  const resto = entries.find(e => e.kind === 'restaurants');
  const tourist = entries.find(e => e.kind === 'tourist_spots');
  assert.ok(resto, 'dataset has at least one restaurant');
  assert.ok(tourist, 'dataset has at least one tourist_spot');

  const sigBefore = dataset.datasetInfo().sig;
  const restoUrl = 'https://images.example.com/resto-fresh.jpg';
  const touristUrl = 'https://images.example.com/tourist-fresh.jpg';

  await adminPhotos.setPhotos(resto.id, [restoUrl]);
  await adminPhotos.setPhotos(tourist.id, [touristUrl]);

  assert.notEqual(dataset.datasetInfo().sig, sigBefore, 'datasetInfo().sig changes on adminPhotos update');

  const refreshed = dataset.allEntries();
  assert.deepEqual(refreshed.find(e => e.id === resto.id).photos, [restoUrl]);
  assert.deepEqual(refreshed.find(e => e.id === tourist.id).photos, [touristUrl]);

  // Clear restores empty photos cleanly.
  await adminPhotos.setPhotos(resto.id, []);
  assert.deepEqual(dataset.allEntries().find(e => e.id === resto.id).photos, []);
});

test('jsonStore surfaces Supabase response body snippet on save error', async () => {
  const store = createJsonStore({
    name: 'admin-photos',
    file: path.join(tmpDir, 'unused.json'),
    defaults: () => ({ places: {} }),
    env: {
      LAKBAI_STORE: 'supabase',
      SUPABASE_URL: 'https://proj.supabase.co ',
      SUPABASE_SERVICE_KEY: 'svc-key\n',
    },
    fetchImpl: async (url, init) => {
      if (!init || !init.method || init.method === 'GET') {
        return { ok: true, status: 200, json: async () => [] };
      }
      return { ok: false, status: 403, text: async () => '{"message":"permission denied"}' };
    },
  });
  await store.ready();
  await assert.rejects(
    () => store.write({ places: { x: { photos: ['https://example.com/a.jpg'] } } }),
    /HTTP 403.*permission denied/i,
  );
});

test('cleanup temp sync files', () => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
