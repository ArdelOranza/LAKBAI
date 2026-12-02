const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');

const overlayFile = path.join(os.tmpdir(), 'lakbai-admin-festivals-' + process.pid + '.json');
process.env.LAKBAI_ADMIN_FESTIVALS_FILE = overlayFile;
try { fs.unlinkSync(overlayFile); } catch { /* fresh */ }
process.env.ADMIN_TOKEN = 'test-admin-token';

const app = require('../index.js');
const AUTH = { 'x-admin-token': 'test-admin-token', 'content-type': 'application/json' };

async function withServer(fn){
  const server = app.listen(0);
  await new Promise(r => server.on('listening', r));
  try { await fn(`http://localhost:${server.address().port}`); }
  finally { server.close(); }
}

test('festival endpoints are token-guarded, validated and persisted', async () => {
  await withServer(async base => {
    // The travelling app reads the list without a token and gets the curated base.
    const pub = await fetch(base + '/api/festivals');
    assert.equal(pub.status, 200);
    const { festivals: pubList } = await pub.json();
    assert.equal(pubList.length, 30);
    assert.ok(pubList.every(f => f.id && f.name && f.town));

    // Admin list is guarded.
    assert.equal((await fetch(base + '/api/admin/festivals')).status, 401);
    const listed = await (await fetch(base + '/api/admin/festivals', { headers: AUTH })).json();
    assert.equal(listed.festivals.length, 30);

    // Validation rejects an impossible month and a non-http photo.
    const badMonth = await fetch(base + '/api/admin/festivals', {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({ name: 'Bad', town: 'Dagupan', month: 13, day: 1 }),
    });
    assert.equal(badMonth.status, 400);
    const badPhoto = await fetch(base + '/api/admin/festivals', {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({ name: 'Bad', town: 'Dagupan', month: 3, day: 1, photos: ['javascript:alert(1)'] }),
    });
    assert.equal(badPhoto.status, 400);

    const created = await fetch(base + '/api/admin/festivals', {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({
        name: 'Test Festival', town: 'Dagupan', district: '4',
        month: 3, day: 21, endMonth: 3, endDay: 22,
        dateLabel: 'March 21–22', blurb: 'A test festival.',
        whatToDo: ['Watch the parade'], photos: ['https://example.com/f.jpg'],
        source: 'https://example.com/festival',
      }),
    });
    assert.equal(created.status, 201);
    const { festival } = await created.json();
    assert.equal(festival.name, 'Test Festival');
    assert.equal(festival.district, 'District 4');
    assert.deepEqual(festival.photos, ['https://example.com/f.jpg']);

    // Editing photos only must not wipe the rest of the row.
    const updated = await fetch(base + '/api/admin/festivals/' + festival.id, {
      method: 'PUT', headers: AUTH, body: JSON.stringify({ photos: [] }),
    });
    assert.equal(updated.status, 200);
    const saved = await updated.json();
    assert.deepEqual(saved.festival.photos, []);
    assert.equal(saved.festival.name, 'Test Festival');
    assert.equal(saved.festival.month, 3);

    const rename = await fetch(base + '/api/admin/festivals/' + festival.id, {
      method: 'PUT', headers: AUTH, body: JSON.stringify({ name: 'Renamed Festival' }),
    });
    assert.equal(rename.status, 200);

    const afterUpdate = await (await fetch(base + '/api/festivals')).json();
    const row = afterUpdate.festivals.find(f => f.id === festival.id);
    assert.equal(row.name, 'Renamed Festival');

    // Deleting an added festival removes it outright.
    const del = await fetch(base + '/api/admin/festivals/' + festival.id, { method: 'DELETE', headers: AUTH });
    assert.equal(del.status, 200);
    const afterDelete = await (await fetch(base + '/api/festivals')).json();
    assert.equal(afterDelete.festivals.some(f => f.id === festival.id), false);
    assert.equal(afterDelete.festivals.length, 30);

    // Deleting a curated festival hides it but keeps the base data intact.
    const baseRow = afterDelete.festivals[0];
    const delBase = await fetch(base + '/api/admin/festivals/' + baseRow.id, { method: 'DELETE', headers: AUTH });
    assert.equal(delBase.status, 200);
    const afterBaseDelete = await (await fetch(base + '/api/festivals')).json();
    assert.equal(afterBaseDelete.festivals.length, 29);
    assert.equal(afterBaseDelete.festivals.some(f => f.id === baseRow.id), false);

    // The overlay is what persisted, not an edit to the committed base JSON.
    const doc = JSON.parse(fs.readFileSync(overlayFile, 'utf8'));
    assert.ok(doc.deleted.includes(baseRow.id));

    // Editing a curated festival stores a patch and shows in the public list.
    const patch = await fetch(base + '/api/admin/festivals/' + baseRow.id, {
      method: 'PUT', headers: AUTH, body: JSON.stringify({ name: 'Patched Festival' }),
    });
    assert.equal(patch.status, 200);
    const afterPatch = await (await fetch(base + '/api/festivals')).json();
    const patched = afterPatch.festivals.find(f => f.id === baseRow.id);
    assert.equal(patched.name, 'Patched Festival');

    // Unknown ids are 404, not silent success.
    const missing = await fetch(base + '/api/admin/festivals/does-not-exist', {
      method: 'DELETE', headers: AUTH,
    });
    assert.equal(missing.status, 404);
  });
});