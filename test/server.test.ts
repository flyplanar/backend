import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readConfig } from '../src/config.ts';
import { buildServer } from '../src/server.ts';
import { listSnapshots, takeDailySnapshot } from '../src/maintenance.ts';
import { flightBody, HOUR, jsonResponse, pushToken } from './helpers.ts';
import { ORIGIN, PASSWORD, startInstance, testConfig } from './harness.ts';

const watch = (n: number) => ({ number: `TP${n}`, date: '2026-12-24', from: 'LIS', to: 'OPO', expoPushToken: pushToken(1), locale: 'fr' });

async function withProvider() {
  const h = await startInstance();
  await h.admin.patch('/api/admin/settings', { aerodataboxKey: 'provider-test-key', aerodataboxGateway: 'direct', providerMonthlyCalls: 0, providerDailyCallsPerUser: 0 });
  h.network.provider = async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    return jsonResponse(flightBody({ departureAt: h.clock.now + 48 * HOUR }));
  };
  return { ...h, phone: await h.phone(h.admin) };
}

test('phones are identified before their request is read', async () => {
  const h = await startInstance();
  try {
    for (const authorization of ['', 'Bearer', 'Bearer plnr_wrong', 'Basic abc']) {
      const response = await h.app.inject({ method: 'POST', url: '/v1/watches', headers: { authorization, 'content-type': 'application/json' }, payload: '{' });
      assert.equal(response.statusCode, 401);
    }
    const phone = await h.phone(h.admin);
    assert.equal((await phone.send('GET', '/v1/flights/TP123/2026-12-24?from=LIS&to=OPO')).json().error, 'provider_not_configured');
  } finally {
    await h.close();
  }
});

test('a session cookie does not open the phone API, nor a phone token the web API', async () => {
  const h = await startInstance();
  try {
    const phone = await h.phone(h.admin);
    assert.equal((await h.admin.get('/v1/me')).statusCode, 401);
    assert.equal((await phone.send('GET', '/api/library')).statusCode, 401);
    assert.equal((await phone.send('GET', '/api/admin/settings')).statusCode, 401);
  } finally {
    await h.close();
  }
});

test('the watch limit holds when requests arrive together', async () => {
  const h = await withProvider();
  try {
    await h.admin.patch('/api/admin/settings', { watchLimitPerDevice: 2 });
    const answers = await Promise.all(Array.from({ length: 15 }, (_, i) => h.phone.send('POST', '/v1/watches', watch(i + 1))));
    assert.equal(answers.filter((r) => r.statusCode === 201).length, 2);
    assert.equal(answers.filter((r) => r.json().error === 'watch_limit_device').length, 13);
  } finally {
    await h.close();
  }
});

test('identical requests share one provider call and people cannot use up the shared key', async () => {
  const h = await withProvider();
  try {
    const url = (n: number) => `/v1/flights/TP${n}/2026-12-24?from=LIS&to=OPO`;
    await Promise.all(Array.from({ length: 10 }, () => h.phone.send('GET', url(1))));
    assert.equal(h.network.providerCalls, 1);
    await h.admin.patch('/api/admin/settings', { providerDailyCallsPerUser: 5 });
    const answers = await Promise.all(Array.from({ length: 12 }, (_, i) => h.phone.send('GET', url(i + 2))));
    assert.equal(answers.filter((r) => r.statusCode === 200).length, 4);
    assert.equal(h.network.providerCalls, 5);
    await h.admin.patch('/api/admin/settings', { providerDailyCallsPerUser: 0, providerMonthlyCalls: 6 });
    assert.equal((await h.phone.send('GET', url(50))).statusCode, 200);
    assert.equal((await h.phone.send('GET', url(51))).json().error, 'provider_rate_limited');
    assert.equal((await h.phone.send('GET', '/v1/flights/TP1/9999-12-31?from=LIS&to=OPO')).json().error, 'date_out_of_range');
  } finally {
    await h.close();
  }
});

test('a removed account leaves the number of its requests, not whose they were', async () => {
  const h = await withProvider();
  try {
    const bob = await h.member('bob@example.org');
    const { id } = (await bob.get('/api/session')).json().user;
    const now = h.clock.now;
    h.ctx.flights.countProviderCall(now, id);
    h.ctx.flights.countProviderCall(now, id);
    assert.equal((await h.admin.delete(`/api/admin/users/${id}`)).statusCode < 300, true);
    assert.equal(h.ctx.flights.providerCalls(now, id).month, 0);
    assert.equal(h.ctx.flights.providerCalls(now).month, 2);
  } finally {
    await h.close();
  }
});

test('watches belong to an account and stop with its phone', async () => {
  const h = await withProvider();
  try {
    const { id } = (await h.phone.send('POST', '/v1/watches', watch(1))).json();
    const other = await (await startPhone(h)).send('DELETE', `/v1/watches/${id}`);
    assert.equal(other.statusCode, 404);
    const [device] = (await h.admin.get('/api/devices')).json().devices;
    await h.admin.delete(`/api/devices/${device.id}`);
    assert.equal(h.ctx.flights.countWatches(), 0);
  } finally {
    await h.close();
  }
});
const startPhone = async (h: Awaited<ReturnType<typeof startInstance>> | Awaited<ReturnType<typeof withProvider>>) => {
  const bob = await h.member('bob@example.org');
  const { token } = (await bob.post('/api/devices', { name: 'Bob' })).json();
  return { send: (method: 'DELETE', url: string) => h.app.inject({ method, url, headers: { authorization: `Bearer ${token}` } }) };
};

test('secrets are write-only, encrypted at rest, and environment values win', async () => {
  const h = await startInstance({ env: { PLANAR_INSTANCE_NAME: 'Family', PLANAR_TRASH_DAYS: '7' } });
  try {
    const saved = await h.admin.patch('/api/admin/settings', { aerodataboxKey: 'very-secret-key', oidcClientSecret: 'other-secret' });
    assert.equal(saved.json().secrets.aerodataboxKey, true);
    const everything = JSON.stringify([saved.body, (await h.admin.get('/api/admin/events')).body, h.ctx.database.all('SELECT * FROM settings')]);
    assert.ok(!everything.includes('very-secret-key') && !everything.includes('other-secret'));
    assert.equal(h.ctx.settings.get('aerodataboxKey'), 'very-secret-key');
    assert.equal(saved.json().values.trashDays, 7);
    assert.equal(saved.json().locked.instanceName, 'PLANAR_INSTANCE_NAME');
    assert.equal((await h.admin.patch('/api/admin/settings', { instanceName: 'Other' })).json().setting, 'instanceName');
    for (const bad of [{ trashDays: 0 }, { nope: 1 }, { __proto__x: 1 }, { publicUrl: 'javascript:alert(1)' }, { providerMonthlyCalls: '5' }, { oidcScopes: 'email' }]) {
      assert.equal((await h.admin.patch('/api/admin/settings', bad)).statusCode, 400);
    }
  } finally {
    await h.close();
  }
});

test('every answer carries the protective headers, and errors do not leak details', async () => {
  const h = await startInstance();
  try {
    for (const url of ['/health', '/api/session', '/nothing', '/v1/me']) {
      const { headers } = await h.app.inject({ url });
      assert.match(String(headers['content-security-policy']), /default-src 'none'.*frame-ancestors 'none'/);
      assert.equal(headers['x-content-type-options'], 'nosniff');
      assert.equal(headers['cache-control'], 'no-store');
      assert.equal(headers['strict-transport-security'], 'max-age=31536000');
    }
    const { paths } = (await h.app.inject({ url: '/openapi.json' })).json();
    assert.ok(Object.keys(paths).every((path) => path.startsWith('/v1/')));
  } finally {
    await h.close();
  }
});

test('addresses are only taken from the configured number of proxies', async () => {
  for (const [trustProxy, forwarded, expected] of [[false, '9.9.9.9', '127.0.0.1'], [1, '6.6.6.6, 9.9.9.9', '9.9.9.9']] as const) {
    const h = await startInstance({ config: { trustProxy } });
    try {
      await h.browser().post('/api/login', { email: 'a@example.org', password: 'x' }, { 'x-forwarded-for': forwarded });
      assert.equal(h.ctx.accounts.listEvents()[0]!.ip, expected);
    } finally {
      await h.close();
    }
  }
});

test('an anonymous request that never ends does not keep its connection', async () => {
  const h = await startInstance();
  try {
    await h.app.listen({ host: '127.0.0.1', port: 0 });
    assert.equal(h.app.server.requestTimeout, 120_000);
    assert.equal(h.app.server.headersTimeout, 15_000);
    const { port } = h.app.server.address() as AddressInfo;
    const started = Date.now();
    await new Promise<void>((closed, fail) => {
      const socket = connect(port, '127.0.0.1');
      socket.on('close', () => closed());
      socket.resume();
      socket.write('POST /v1/watches HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{');
      setTimeout(() => fail(new Error('still open')), 5000).unref();
    });
    assert.ok(Date.now() - started < 5000);
  } finally {
    await h.close();
  }
});

test('parallel large uploads share a fixed amount of memory, given back when a client leaves', async () => {
  const h = await startInstance();
  try {
    const { token } = await h.phone(h.admin);
    await h.app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = h.app.server.address() as AddressInfo;
    const other = await h.phone(await h.member('bob@example.org'));
    const upload = (bearer = token) => new Promise<{ first: string; end: () => void }>((ready) => {
      const socket = connect(port, '127.0.0.1');
      socket.on('error', () => {});
      const waiting = setTimeout(() => ready({ first: '', end: () => socket.destroy() }), 400);
      socket.once('data', (data) => { clearTimeout(waiting); ready({ first: String(data).split('\r\n')[0]!, end: () => socket.destroy() }); });
      socket.write(`PUT /v1/backup/tracks/track-0001 HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${bearer}\r\nContent-Type: application/json\r\nContent-Length: ${32 * 1024 * 1024}\r\n\r\n{`);
    });
    // One account takes half of the room at most, so the others can still back up.
    const uploads = await Promise.all(Array.from({ length: 5 }, () => upload()));
    assert.equal(uploads.filter((u) => u.first === '').length, 3);
    assert.equal(uploads.filter((u) => u.first.includes('503')).length, 2);
    uploads.push(await upload(other.token));
    assert.equal(uploads.at(-1)!.first, '');
    for (const { end } of uploads) end();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const again = await upload();
    assert.equal(again.first, '');
    again.end();
  } finally {
    await h.close();
  }
});

test('data survives a restart, in private files, with a daily snapshot', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'planar-test-'));
  const config = { ...testConfig, dataDir };
  try {
    const first = await buildServer({ config });
    await first.app.inject({
      method: 'POST', url: '/api/setup', headers: { host: 'planar.test', origin: ORIGIN, 'x-planar-web': '1' },
      payload: { code: 'TEST-CODE-1234', email: 'a@example.org', name: 'A', password: PASSWORD, publicUrl: ORIGIN },
    });
    first.ctx.settings.update({ aerodataboxKey: 'kept-secret' });
    const day = Date.parse('2026-12-22T00:00:00Z');
    assert.equal(await takeDailySnapshot(first.ctx.database, dataDir, 2, day), true);
    assert.equal(await takeDailySnapshot(first.ctx.database, dataDir, 2, day + HOUR), false);
    for (const n of [1, 2, 3]) await takeDailySnapshot(first.ctx.database, dataDir, 2, day + n * 24 * HOUR);
    assert.deepEqual(listSnapshots(dataDir).map((s) => s.name), ['planar-2026-12-25.sqlite', 'planar-2026-12-24.sqlite']);
    await first.app.close();

    assert.equal(statSync(join(dataDir, 'secret.key')).mode & 0o777, 0o600);
    assert.ok(!readFileSync(join(dataDir, 'planar.sqlite')).includes('kept-secret'));
    const second = await buildServer({ config });
    assert.equal(second.ctx.accounts.count(), 1);
    assert.equal(second.ctx.settings.get('aerodataboxKey'), 'kept-secret');
    await second.app.close();
  } finally {
    rmSync(dataDir, { recursive: true });
  }
});

test('mistakes in the environment are explained', async () => {
  assert.throws(() => readConfig({ PORT: 'abc' }), /PORT/);
  assert.throws(() => readConfig({ PLANAR_TRUST_PROXY: 'yes' }), /PLANAR_TRUST_PROXY/);
  assert.throws(() => readConfig({ PLANAR_SECRET_KEY: 'short' }), /PLANAR_SECRET_KEY/);
  assert.equal(readConfig({}).trustProxy, false);
  await assert.rejects(startInstance({ env: { PLANAR_TRASH_DAYS: 'many' }, setup: false }), /PLANAR_TRASH_DAYS must be a whole number/);
});
