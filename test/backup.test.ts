import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewLine } from '../src/backup.ts';
import { flight, startInstance, track } from './harness.ts';

const DAY = 24 * 60 * 60 * 1000;

test('flights and tracks come back exactly as they were sent', async () => {
  const h = await startInstance();
  try {
    const phone = await h.phone(h.admin);
    const items = [flight('flight-0001', { future_column: 'kept' }), flight('flight-0002')];
    assert.deepEqual((await phone.send('POST', '/v1/backup/flights', { items })).json(), { saved: 2 });
    const sent = track(1500);
    assert.equal((await phone.send('PUT', '/v1/backup/tracks/track-0001', sent)).statusCode, 204);

    const manifest = (await phone.send('GET', '/v1/backup/manifest')).json();
    assert.deepEqual(manifest.flights.map((f: { id: string }) => f.id), ['flight-0001', 'flight-0002']);
    assert.deepEqual(manifest.tracks, [{ id: 'track-0001', revision: 'rev-1', deleted: false }]);
    assert.ok(manifest.usage.bytes > 0);

    const first = (await phone.send('GET', '/v1/backup/flights?limit=1')).json();
    assert.deepEqual(first.items[0].data, items[0]!.data);
    const second = (await phone.send('GET', `/v1/backup/flights?limit=1&after=${first.next}`)).json();
    assert.deepEqual([second.items[0].id, second.next], ['flight-0002', null]);
    assert.deepEqual((await phone.send('GET', '/v1/backup/tracks/track-0001')).json(), { id: 'track-0001', ...sent });
    // Reading only the headers would cost as much as the track: there is no such route.
    for (const url of ['/api/tracks/track-0001', '/api/export']) assert.equal((await h.admin.send('HEAD' as 'GET', url)).statusCode, 404);
    // A track in the trash is not restored on a phone, but still opens on the web.
    await phone.send('POST', '/v1/backup/deletions', { flights: [], tracks: ['track-0001'] });
    assert.equal((await phone.send('GET', '/v1/backup/tracks/track-0001')).statusCode, 404);
    assert.equal((await h.admin.get('/api/tracks/track-0001')).statusCode, 200);
  } finally {
    await h.close();
  }
});

test('one account never sees or changes the data of another, even with the same ids', async () => {
  const h = await startInstance();
  try {
    const mine = await h.phone(h.admin);
    const bob = await h.member('bob@example.org');
    const his = await h.phone(bob);
    await mine.send('POST', '/v1/backup/flights', { items: [flight('flight-0001', { seat: 'mine' })] });
    await mine.send('PUT', '/v1/backup/tracks/track-0001', track());

    assert.deepEqual((await his.send('GET', '/v1/backup/manifest')).json().flights, []);
    assert.equal((await his.send('GET', '/v1/backup/tracks/track-0001')).statusCode, 404);
    assert.equal((await bob.get('/api/tracks/track-0001')).statusCode, 404);
    await his.send('POST', '/v1/backup/deletions', { flights: ['flight-0001'], tracks: ['track-0001'] });
    await bob.post('/api/library/erase', { flights: ['flight-0001'], tracks: ['track-0001'] });
    await his.send('POST', '/v1/backup/flights', { items: [flight('flight-0001', { seat: 'his' })] });

    const library = (await h.admin.get('/api/library')).json();
    assert.deepEqual([library.flights[0].data.seat, library.flights[0].deletedAt, library.tracks.length], ['mine', null, 1]);
  } finally {
    await h.close();
  }
});

test('deleted records wait in the trash, can come back, and are erased after the delay', async () => {
  const h = await startInstance();
  try {
    const phone = await h.phone(h.admin);
    const items = ['flight-0001', 'flight-0002', 'flight-0003'].map((id) => flight(id));
    await phone.send('POST', '/v1/backup/flights', { items });
    await phone.send('POST', '/v1/backup/deletions', { flights: items.map((f) => f.id) });
    assert.deepEqual((await phone.send('GET', '/v1/backup/flights')).json().items, []);
    await h.admin.post('/api/library/restore', { flights: ['flight-0001'], tracks: [] });
    await phone.send('POST', '/v1/backup/flights', { items: [items[1]!] });
    assert.deepEqual((await phone.send('GET', '/v1/backup/manifest')).json().flights.map((f: { deleted: boolean }) => f.deleted), [false, false, true]);

    // Erasing for good only works from the trash.
    await h.admin.post('/api/library/erase', { flights: ['flight-0001'], tracks: [] });
    assert.equal((await h.admin.get('/api/library')).json().flights.length, 3);
    h.clock.now += 29 * DAY;
    h.ctx.backup.purgeTrash(30);
    assert.equal(h.ctx.database.all('SELECT id FROM backup_flights').length, 3);
    h.clock.now += 2 * DAY;
    h.ctx.backup.purgeTrash(30);
    assert.equal(h.ctx.database.all('SELECT id FROM backup_flights').length, 2);

    // A phone that still holds the erased flight learns it was deleted, and can only bring it back on purpose.
    const listed = async () => (await phone.send('GET', '/v1/backup/manifest')).json().flights.at(-1);
    assert.deepEqual(await listed(), { id: 'flight-0003', revision: 'r-flight-0003', deleted: true });
    assert.equal(h.ctx.database.all('SELECT * FROM backup_erased').some((row) => 'data' in row), false);
    await phone.send('POST', '/v1/backup/flights', { items: [{ ...items[2]!, revision: 'edited' }] });
    assert.deepEqual(await listed(), { id: 'flight-0003', revision: 'edited', deleted: false });
  } finally {
    await h.close();
  }
});

test('invalid records are refused as a whole, with a reason', async () => {
  const h = await startInstance();
  try {
    const phone = await h.phone(h.admin);
    const bad = [
      { ...flight('flight-0001'), id: '../etc' },
      flight('flight-0001', { dep_lat: 95 }),
      flight('flight-0001', { departure_date: 'soon' }),
      flight('flight-0001', { nested: { a: 1 } }),
      flight('flight-0001', { arr_name: 'x'.repeat(9000) }),
    ];
    for (const item of bad) {
      const response = await phone.send('POST', '/v1/backup/flights', { items: [flight('flight-good'), item] });
      assert.deepEqual([response.statusCode, response.json().error], [400, 'invalid_backup']);
    }
    assert.deepEqual((await phone.send('GET', '/v1/backup/manifest')).json().flights, []);

    const unordered = track();
    unordered.points.t = [1000, 1000, 3000];
    const uneven = track();
    uneven.points.lat.pop();
    const hostile = track(3, { summary: 'not json' });
    for (const input of [unordered, uneven, hostile, { ...track(), revision: '' }]) {
      assert.equal((await phone.send('PUT', '/v1/backup/tracks/track-0001', input)).statusCode, 400);
    }
  } finally {
    await h.close();
  }
});

test('a full account is told so and nothing is saved', async () => {
  const h = await startInstance();
  try {
    const phone = await h.phone(h.admin);
    await h.admin.patch('/api/admin/settings', { backupQuotaMb: 1 });
    const items = Array.from({ length: 200 }, (_, i) => flight(`flight-${1000 + i}`, { arr_name: 'x'.repeat(7000) }));
    const full = await phone.send('POST', '/v1/backup/flights', { items });
    assert.deepEqual([full.statusCode, full.json().error], [413, 'quota_exceeded']);
    assert.deepEqual((await phone.send('GET', '/v1/backup/manifest')).json().flights, []);
  } finally {
    await h.close();
  }
});

test('an export can be imported in another account, and importing twice adds nothing', async () => {
  const h = await startInstance();
  try {
    const phone = await h.phone(h.admin);
    await phone.send('POST', '/v1/backup/flights', { items: [flight('flight-0001')] });
    await phone.send('PUT', '/v1/backup/tracks/track-0001', track(4500));
    const file = (await h.admin.get('/api/export')).json();
    assert.equal(file.tracks[0].points.length, 4500);
    assert.equal(file.tracks[0].points[0].altGnssM, 100.5);

    const bob = await h.member('bob@example.org');
    assert.deepEqual((await bob.post('/api/import', file)).json(), { flights: 1, tracks: 1, skipped: 0 });
    assert.deepEqual((await bob.post('/api/import', file)).json(), { flights: 0, tracks: 0, skipped: 2 });
    assert.deepEqual((await bob.get('/api/tracks/track-0001')).json().points, track(4500).points);
    assert.equal((await bob.post('/api/import', { hello: 1 })).json().error, 'invalid_import');
    assert.equal((await bob.post('/api/import', { formatVersion: 1, flights: [null], tracks: [] })).statusCode, 400);
  } finally {
    await h.close();
  }
});

test('the preview keeps both ends and stays small', () => {
  const lat = Array.from({ length: 10_000 }, (_, i) => i / 1000);
  const line = previewLine({ lat, lon: lat });
  assert.equal(line.length, 160);
  assert.deepEqual([line[0], line.at(-1)], [[0, 0], [9.999, 9.999]]);
  assert.deepEqual(previewLine({ lat: [], lon: [] }), []);
  assert.deepEqual(previewLine({ lat: [1], lon: [2] }), [[2, 1]]);
});
