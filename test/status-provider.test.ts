/** The administrator's choice of flight data provider, from the settings to the phone. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startInstance } from './harness.ts';
import { flightBody, HOUR, jsonResponse, MINUTE, pushToken, tp123, userId, watchHarness } from './helpers.ts';

const URL_24 = '/v1/flights/TP123/2026-12-24?from=LIS&to=OPO';
const departureAt = Date.parse('2026-12-24T09:00:00Z');
const at = (ms: number) => new Date(ms).toISOString();

const flightAwareBody = (gate = '10', departure = departureAt, over: object = {}) => ({
  flights: [{
    ident: 'TAP123', ident_iata: 'TP123', operator_iata: 'TP', operator_icao: 'TAP', registration: 'CS-TNX',
    origin: { code_icao: 'LPPT', code_iata: 'LIS', timezone: 'Europe/Lisbon' },
    destination: { code_icao: 'LPPR', code_iata: 'OPO', timezone: 'Europe/Lisbon' },
    scheduled_out: at(departure), scheduled_in: at(departure + HOUR), gate_origin: gate, status: 'Scheduled', ...over,
  }],
});
const timetableBody = (departure: number) => ({
  scheduled: [{
    ident: 'TAP123', ident_iata: 'TP123', origin: 'LPPT', origin_icao: 'LPPT', origin_iata: 'LIS',
    destination: 'LPPR', destination_icao: 'LPPR', destination_iata: 'OPO', aircraft_type: 'A320',
    scheduled_out: at(departure), scheduled_in: at(departure + HOUR),
  }],
});
/** What the free plan documents: local times, no status, delay, gate or UTC time. */
const airLabsFreeBody = { response: { flight_iata: 'TP123', airline_iata: 'TP', dep_iata: 'LIS', dep_time: '2026-12-24 09:00', arr_iata: 'OPO', arr_time: '2026-12-24 10:00', aircraft_icao: 'A320' } };

test('only the selected provider is asked, with its own key, and it is credited', async () => {
  const h = await startInstance({ now: departureAt - 24 * HOUR });
  try {
    const phone = await h.phone(h.admin);
    h.network.provider = (url) => url.includes('flightaware') ? jsonResponse(flightAwareBody())
      : url.includes('airlabs') ? jsonResponse(airLabsFreeBody) : jsonResponse(flightBody({ departureAt }));
    await h.admin.patch('/api/admin/settings', { aerodataboxKey: 'adb-key', aerodataboxGateway: 'direct', flightawareKey: 'fa-key', airlabsKey: 'al-key' });

    const expected = [
      ['aerodatabox', 'AeroDataBox', 'https://api.aerodatabox.com/', 'adb-key'],
      ['flightaware', 'FlightAware', 'https://aeroapi.flightaware.com/', 'fa-key'],
      ['airlabs', 'AirLabs', 'https://airlabs.co/', 'al-key'],
    ] as const;
    for (const [id, name, base, key] of expected) {
      assert.equal((await h.admin.patch('/api/admin/settings', { statusProvider: id })).statusCode, 200);
      const calls = h.network.providerCalls;
      const response = await phone.send('GET', URL_24);
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(response.json().report.provider, id);
      assert.equal(response.json().attribution.name, name);
      // Never the answer another provider gave: each one has its own cache.
      assert.equal(h.network.providerCalls, calls + 1);
      assert.ok(h.network.providerUrls.at(-1)!.startsWith(base));
      const sent = h.network.providerUrls.at(-1)! + JSON.stringify(h.network.providerHeaders.at(-1));
      for (const other of ['adb-key', 'fa-key', 'al-key']) assert.equal(sent.includes(other), other === key, `${id} ${other}`);
      assert.equal((await phone.send('GET', URL_24)).headers['x-planar-cache'], 'HIT');
    }
  } finally {
    await h.close();
  }
});

test('a provider without a key is not configured, whatever other keys are saved', async () => {
  const h = await startInstance();
  try {
    const phone = await h.phone(h.admin);
    await h.admin.patch('/api/admin/settings', { aerodataboxKey: 'adb-key', statusProvider: 'flightaware' });
    assert.equal((await phone.send('GET', URL_24)).json().error, 'provider_not_configured');
    assert.equal((await h.admin.get('/api/admin/status')).json().provider.configured, false);
    assert.equal(h.network.providerCalls, 0);
    const saved = await h.admin.patch('/api/admin/settings', { flightawareKey: 'fa-key', airlabsKey: 'al-key' });
    assert.deepEqual([saved.json().secrets.flightawareKey, saved.json().secrets.airlabsKey], [true, true]);
    assert.ok(!/fa-key|al-key/.test(saved.body));
    assert.equal((await h.admin.patch('/api/admin/settings', { statusProvider: 'opensky' })).statusCode, 400);
  } finally {
    await h.close();
  }
});

test('the provider and its key can come from the environment', async () => {
  const h = await startInstance({ env: { PLANAR_STATUS_PROVIDER: 'airlabs', PLANAR_AIRLABS_KEY: 'al-key', PLANAR_FLIGHTAWARE_KEY: 'fa-key' } });
  try {
    assert.equal(h.ctx.settings.get('statusProvider'), 'airlabs');
    assert.equal(h.ctx.settings.get('airlabsKey'), 'al-key');
    assert.equal(h.ctx.settings.get('flightawareKey'), 'fa-key');
    assert.equal(h.ctx.status.configured, true);
  } finally {
    await h.close();
  }
});

test('FlightAware gives the timetable before its status window opens, and every request is counted', async () => {
  const h = await startInstance({ now: departureAt - 20 * 24 * HOUR });
  try {
    const phone = await h.phone(h.admin);
    await h.admin.patch('/api/admin/settings', { statusProvider: 'flightaware', flightawareKey: 'fa-key' });
    h.network.provider = (url) => jsonResponse(url.includes('/schedules/') ? timetableBody(departureAt)
      : url.includes('/airports/') ? { timezone: 'Europe/Lisbon' } : flightAwareBody());
    const early = await phone.send('GET', URL_24);
    assert.equal(early.statusCode, 200, early.body);
    assert.deepEqual([early.json().report.status, early.json().report.departure.scheduledLocal], ['scheduled', '09:00']);
    const { month } = (await h.admin.get('/api/admin/status')).json().provider;
    assert.equal(month, h.network.providerCalls);
    h.clock.now = departureAt - 24 * HOUR;
    assert.equal((await phone.send('GET', URL_24)).statusCode, 200);
    assert.equal((await h.admin.get('/api/admin/status')).json().provider.month, h.network.providerCalls);
    assert.match(h.network.providerUrls.at(-1)!, /\/flights\/TP123/);
  } finally {
    await h.close();
  }
});

test('a watch made from the timetable only announces real news in the first live status', async () => {
  const onTime = { estimated_out: at(day) };
  const delayed = { departure_delay: 3600, status: 'Delayed' };
  // Nine days ahead, the first report has expired by the first check; four days ahead, it is still there.
  for (const [days, over, pushes] of [[9, onTime, 0], [9, delayed, 1], [4, onTime, 0], [4, delayed, 1]] as const) {
    const h = watchHarness(day - days * 24 * HOUR);
    try {
      Object.assign(h.settings, { provider: 'flightaware', key: 'fa-key' });
      h.network.provider = (url) => jsonResponse(url.includes('/schedules/') ? timetableBody(day) : { timezone: 'Europe/Lisbon' });
      const { watch } = (await h.watches.create(input(1)))!;
      assert.equal(watch.nextCheckAt, day - 24 * HOUR);
      h.network.provider = () => jsonResponse(flightAwareBody('22', day, over));
      h.clock.now = watch.nextCheckAt;
      await h.watches.runDue();
      assert.equal(h.network.pushes.length, pushes);
      assert.equal(h.store.getWatch(watch.id)!.notified?.departure.gate, '22');
    } finally {
      h.close();
    }
  }
});

test('the free AirLabs plan gives scheduled times but cannot be watched', async () => {
  const h = await startInstance({ now: departureAt - 24 * HOUR });
  try {
    const phone = await h.phone(h.admin);
    await h.admin.patch('/api/admin/settings', { statusProvider: 'airlabs', airlabsKey: 'al-key' });
    h.network.provider = () => jsonResponse(airLabsFreeBody);
    const { report } = (await phone.send('GET', URL_24)).json();
    assert.deepEqual([report.status, report.departure.scheduledLocal, report.arrival.scheduledLocal], ['unknown', '09:00', '10:00']);
    const watch = await phone.send('POST', '/v1/watches', { number: 'TP123', date: '2026-12-24', from: 'LIS', to: 'OPO', expoPushToken: pushToken(1) });
    assert.deepEqual([watch.statusCode, watch.json().error], [422, 'flight_not_schedulable']);
  } finally {
    await h.close();
  }
});

const day = Date.parse('2026-12-21T09:00:00Z');
const input = (n: number, number = 'TP123') => ({ ...tp123, number, userId, deviceId: `phone-${n}`, expoPushToken: pushToken(n), locale: 'fr' as const });

test('changing provider sends no notification by itself, and later changes credit the new one', async () => {
  const h = watchHarness(day - 5 * HOUR);
  try {
    h.network.provider = () => jsonResponse(flightBody({ departureAt: day }));
    const { watch } = (await h.watches.create(input(1)))!;
    Object.assign(h.settings, { provider: 'flightaware', key: 'fa-key' });
    h.network.provider = () => jsonResponse(flightAwareBody('22', day));
    h.clock.now = watch.nextCheckAt;
    await h.watches.runDue();
    assert.equal(h.network.pushes.length, 0);
    assert.equal(h.store.getWatch(watch.id)!.notified?.provider, 'flightaware');

    h.network.provider = () => jsonResponse(flightAwareBody('30', day));
    h.clock.now = h.store.getWatch(watch.id)!.nextCheckAt;
    await h.watches.runDue();
    assert.equal(h.network.pushes.length, 1);
    assert.match(String(h.network.pushes[0]!.body), /porte de départ\. Données FlightAware \(https:\/\/www\.flightaware\.com\)/);
  } finally {
    h.close();
  }
});

test('a limit counted per minute pauses the checks for minutes, not for an hour', async () => {
  const h = watchHarness(day - 5 * HOUR);
  try {
    Object.assign(h.settings, { provider: 'flightaware', key: 'fa-key' });
    h.network.provider = () => jsonResponse(flightAwareBody('10', day));
    const { watch } = (await h.watches.create(input(1)))!;
    h.network.provider = () => jsonResponse({}, 429);
    h.clock.now = watch.nextCheckAt;
    await h.watches.runDue();
    assert.equal(h.watches.state(), 'paused');
    h.network.provider = () => jsonResponse(flightAwareBody('30', day));
    h.clock.now += 3 * MINUTE;
    await h.watches.runDue();
    assert.equal(h.watches.state(), 'running');
    assert.equal(h.network.pushes.length, 1);
  } finally {
    h.close();
  }
});

test('a cancellation found right after changing provider is still announced', async () => {
  const h = watchHarness(day - 5 * HOUR);
  try {
    h.network.provider = () => jsonResponse(flightBody({ departureAt: day }));
    const { watch } = (await h.watches.create(input(1)))!;
    Object.assign(h.settings, { provider: 'flightaware', key: 'fa-key' });
    h.network.provider = () => jsonResponse(flightAwareBody('22', day, { cancelled: true, status: 'Cancelled' }));
    h.clock.now = watch.nextCheckAt;
    await h.watches.runDue();
    assert.equal(h.network.pushes.length, 1);
    assert.match(String(h.network.pushes[0]!.body), /^Changement : statut\./);
    assert.equal(h.store.getWatch(watch.id), null);
  } finally {
    h.close();
  }
});

test('a limit counted per minute does not end a watch after arrival', async () => {
  const h = watchHarness(day - 5 * HOUR);
  try {
    Object.assign(h.settings, { provider: 'flightaware', key: 'fa-key' });
    h.network.provider = () => jsonResponse(flightAwareBody('10', day));
    const { watch } = (await h.watches.create(input(1)))!;
    h.network.provider = () => jsonResponse({}, 429);
    const arrival = day + HOUR;
    for (h.clock.now = arrival; h.clock.now < arrival + HOUR; h.clock.now += MINUTE) await h.watches.runDue();
    assert.ok(h.store.getWatch(watch.id));
    h.network.provider = () => jsonResponse(flightAwareBody('10', day, { actual_out: at(day), actual_in: at(arrival + 50 * MINUTE) }));
    for (; h.clock.now < arrival + 3 * HOUR; h.clock.now += MINUTE) await h.watches.runDue();
    assert.equal(h.network.pushes.length, 1);
    assert.equal(h.store.getWatch(watch.id), null);

    // Still bounded when the provider never answers again.
    h.clock.now = day - 5 * HOUR;
    h.network.provider = () => jsonResponse(flightAwareBody('10', day));
    const second = (await h.watches.create(input(2)))!.watch;
    h.network.provider = () => jsonResponse({}, 429);
    h.clock.now = second.expiresAt + MINUTE;
    await h.watches.runDue();
    assert.equal(h.store.getWatch(second.id), null);
  } finally {
    h.close();
  }
});

for (const status of [401, 429]) {
  test(`a late HTTP ${status} from the previous provider does not stop the new one`, async () => {
    const h = watchHarness(day - 5 * HOUR);
    try {
      h.network.provider = () => jsonResponse(flightBody({ departureAt: day }));
      const { watch } = (await h.watches.create(input(1)))!;
      let answer!: (response: Response) => void;
      h.network.provider = () => new Promise<Response>((resolve) => { answer = resolve; });
      h.clock.now = watch.nextCheckAt;
      const pass = h.watches.runDue();
      while (!answer) await new Promise((resolve) => setImmediate(resolve));
      Object.assign(h.settings, { provider: 'flightaware', key: 'fa-key' });
      h.watches.resume();
      answer(jsonResponse({}, status));
      await pass;
      assert.equal(h.watches.state(), 'running');
      h.network.provider = () => jsonResponse(flightAwareBody('10', day));
      h.clock.now += MINUTE;
      await h.watches.runDue();
      assert.equal(h.store.getWatch(watch.id)!.snapshot?.provider, 'flightaware');
    } finally {
      h.close();
    }
  });
}

test('the other providers answer in turn when backup sources are on', async () => {
  const h = await startInstance({ now: departureAt - 24 * HOUR });
  try {
    const phone = await h.phone(h.admin);
    await h.admin.patch('/api/admin/settings', { statusProvider: 'flightaware', flightawareKey: 'fa-key', aerodataboxKey: 'adb-key', aerodataboxGateway: 'direct' });
    const adb = () => jsonResponse(flightBody({ departureAt }));
    h.network.provider = (url) => url.includes('flightaware') ? jsonResponse({}, 404) : adb();
    assert.equal((await phone.send('GET', URL_24)).statusCode, 404);
    assert.ok(h.network.providerUrls.every((url) => url.includes('flightaware')));

    await h.admin.patch('/api/admin/settings', { statusFallback: true });
    const found = await phone.send('GET', URL_24);
    assert.deepEqual([found.statusCode, found.json().report.provider, found.json().attribution.name], [200, 'aerodatabox', 'AeroDataBox']);
    // No key for AirLabs: never asked.
    assert.ok(!h.network.providerUrls.some((url) => url.includes('airlabs')));

    // A refused key is reported, and that provider is left alone while the other answers.
    h.clock.now += HOUR;
    h.network.provider = (url) => url.includes('flightaware') ? jsonResponse({}, 401) : adb();
    assert.equal((await phone.send('GET', URL_24)).json().report.provider, 'aerodatabox');
    const problems = async () => (await h.admin.get('/api/admin/status')).json().provider.problems;
    assert.deepEqual(await problems(), [{ provider: 'flightaware', reason: 'auth' }]);
    h.clock.now += 35 * MINUTE;
    const calls = h.network.providerUrls.filter((url) => url.includes('flightaware')).length;
    assert.equal((await phone.send('GET', URL_24)).statusCode, 200);
    assert.equal(h.network.providerUrls.filter((url) => url.includes('flightaware')).length, calls);

    // The test asks the provider it names, even a resting one, and a success ends its rest.
    const check = (provider: string) => h.admin.post('/api/admin/provider/test', { provider });
    assert.equal((await check('flightaware')).json().error, 'provider_auth_failed');
    assert.equal((await check('airlabs')).json().error, 'provider_not_configured');
    h.network.provider = () => jsonResponse({}, 404);
    assert.equal((await check('flightaware')).statusCode, 204);
    assert.deepEqual(await problems(), []);
  } finally {
    await h.close();
  }
});

test('watches go on with a backup source, and stop only when every key is refused', async () => {
  const h = watchHarness(day - 5 * HOUR);
  try {
    Object.assign(h.settings, { provider: 'flightaware', key: 'fa-key', fallbacks: [{ provider: 'aerodatabox', key: 'adb-key' }] });
    h.network.provider = () => jsonResponse(flightAwareBody('10', day));
    const { watch } = (await h.watches.create(input(1)))!;
    h.network.provider = (url) => url.includes('flightaware') ? jsonResponse({}, 401) : jsonResponse(flightBody({ departureAt: day, status: 'Delayed', delayMinutes: 60 }));
    h.clock.now = watch.nextCheckAt;
    await h.watches.runDue();
    assert.equal(h.watches.state(), 'running');
    assert.equal(h.network.pushes.length, 1);
    assert.match(String(h.network.pushes[0]!.body), /statut\. Données AeroDataBox/);
    // One key refused, the other source only down: checks will resume by themselves.
    h.network.provider = (url) => jsonResponse({}, url.includes('flightaware') ? 401 : 500);
    h.clock.now = h.store.getWatch(watch.id)!.nextCheckAt;
    await h.watches.runDue();
    assert.equal(h.watches.state(), 'running');
    h.network.provider = () => jsonResponse({}, 401);
    h.clock.now = h.store.getWatch(watch.id)!.nextCheckAt;
    await h.watches.runDue();
    assert.equal(h.watches.state(), 'rejected');
  } finally {
    h.close();
  }
});
