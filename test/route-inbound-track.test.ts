/** Finding a flight by its route, the previous flight of its aircraft, the path it flew, and what is left to spend. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startInstance } from './harness.ts';
import { flightBody, HOUR, jsonResponse, MINUTE } from './helpers.ts';
import { buildTrips } from '../web/src/trips.ts';

const departureAt = Date.parse('2026-12-24T09:00:00Z');
const DAY = 24 * HOUR;
const at = (ms: number) => new Date(ms).toISOString();
const FLIGHT = '/v1/flights/TP123/2026-12-24';
const ROUTE = '?from=LIS&to=OPO';

async function instance(settings: object, now = departureAt - 3 * HOUR) {
  const h = await startInstance({ now });
  await h.admin.patch('/api/admin/settings', settings);
  return { ...h, newPhone: h.phone, phone: await h.phone(h.admin) };
}

const faFlight = (over: object = {}) => ({
  fa_flight_id: 'TAP123-1', inbound_fa_flight_id: 'TAP122-1', ident: 'TAP123', ident_iata: 'TP123', registration: 'CS-TNX',
  origin: { code_icao: 'LPPT', code_iata: 'LIS', timezone: 'Europe/Lisbon' },
  destination: { code_icao: 'LPPR', code_iata: 'OPO', timezone: 'Europe/Lisbon' },
  scheduled_out: at(departureAt), scheduled_in: at(departureAt + HOUR), status: 'Scheduled', ...over,
});

test('a route is searched once for everyone, and the answer credits its provider', async () => {
  const h = await instance({ aerodataboxKey: 'adb-key', aerodataboxGateway: 'direct' });
  try {
    const row = (number: string, iata: string, hour: string) => ({
      number, status: 'Expected', airline: { name: 'Test Air' },
      departure: { scheduledTime: { utc: `2026-12-24 ${hour}Z`, local: `2026-12-24 ${hour}+00:00` } },
      arrival: { airport: { iata }, scheduledTime: { utc: '2026-12-24 20:00Z', local: '2026-12-24 20:00+00:00' } },
    });
    h.network.provider = (url) => jsonResponse({ departures: url.includes('T00:00') ? [row('TP 9', 'OPO', '10:00'), row('TP 7', 'MAD', '09:00'), row('TP 5', 'OPO', '07:00')] : [] });
    const found = await h.phone.send('GET', '/v1/routes/lis/OPO/2026-12-24');
    assert.equal(found.statusCode, 200, found.body);
    assert.deepEqual(found.json().flights.map((f: { number: string }) => f.number), ['TP5', 'TP9']);
    assert.equal(found.json().flights[0].departureLocal, '07:00');
    assert.equal(found.json().attribution.name, 'AeroDataBox');
    assert.equal(h.network.providerCalls, 2);
    await h.phone.send('GET', '/v1/routes/LIS/OPO/2026-12-24');
    assert.equal(h.network.providerCalls, 2);
    assert.equal((await h.phone.send('GET', '/v1/routes/LIS/OPO/2099-12-24')).json().error, 'date_out_of_range');
  } finally {
    await h.close();
  }
});

test('a route FlightAware lists is dated at the departure airport; the next provider is asked when it lists none', async () => {
  const h = await instance({ statusProvider: 'flightaware', flightawareKey: 'fa-key', airlabsKey: 'al-key', statusFallback: true });
  try {
    let listed: object[] = [
      { ident: 'XX1', ident_iata: 'XX1', origin_icao: 'KLAX', scheduled_out: '2026-12-25T05:00:00Z', scheduled_in: '2026-12-25T10:00:00Z' },
      { ident: 'XX2', ident_iata: 'XX2', origin_icao: 'KLAX', scheduled_out: '2026-12-24T05:00:00Z', scheduled_in: '2026-12-24T10:00:00Z' },
    ];
    h.network.provider = (url) => jsonResponse(url.includes('airlabs') ? { response: [{ flight_iata: 'YY3', dep_time: '08:00', arr_time: '09:00' }] }
      : url.includes('/airports/') ? { timezone: 'America/Los_Angeles' } : { scheduled: listed });
    // 05:00 UTC on the 25th is the evening of the 24th in Los Angeles.
    const found = (await h.phone.send('GET', '/v1/routes/LAX/JFK/2026-12-24')).json();
    assert.deepEqual([found.flights.map((f: { number: string }) => f.number), found.attribution.name], [['XX1'], 'FlightAware']);
    listed = [];
    const other = (await h.phone.send('GET', '/v1/routes/LAX/SFO/2026-12-24')).json();
    assert.deepEqual([other.flights[0].number, other.attribution.name], ['YY3', 'AirLabs']);
  } finally {
    await h.close();
  }
});

test('no flight on a route is an empty list, not an error', async () => {
  const h = await instance({ aerodataboxKey: 'adb-key', aerodataboxGateway: 'direct' });
  try {
    h.network.provider = () => new Response(null, { status: 204 });
    const none = await h.phone.send('GET', '/v1/routes/LIS/LFXX/2026-12-24');
    assert.equal(none.statusCode, 200, none.body);
    assert.deepEqual(none.json(), { flights: [], attribution: null });
  } finally {
    await h.close();
  }
});

test('the previous flight of the aircraft comes from the provider of the flight', async () => {
  const h = await instance({ aerodataboxKey: 'adb-key', aerodataboxGateway: 'direct' });
  try {
    const mine = (flightBody({ departureAt }) as object[]).map((f) => ({ ...f, aircraft: { reg: 'CS-TNX', modeS: '4951AB', model: 'Airbus A320' } }));
    const previous = (flightBody({ departureAt: departureAt - 3 * HOUR, from: 'FNC', to: 'LIS', status: 'EnRoute' }) as Record<string, object>[])
      .map((f) => ({ ...f, number: 'TP 122', arrival: { ...f.arrival, airport: { iata: 'LIS', icao: 'LPPT' } }, location: { lat: 36, lon: -12, reportedAtUtc: '2026-12-24 05:58Z' } }));
    h.network.provider = (url) => jsonResponse(url.includes('/flights/reg/') ? previous : mine);
    assert.equal((await h.phone.send('GET', FLIGHT + ROUTE)).json().report.aircraft.icao24, '4951ab');
    const inbound = await h.phone.send('GET', `${FLIGHT}/inbound${ROUTE}`);
    assert.equal(inbound.statusCode, 200, inbound.body);
    assert.deepEqual([inbound.json().report.number.replace(' ', ''), inbound.json().position.lat, inbound.json().attribution.name], ['TP122', 36, 'AeroDataBox']);
    const calls = h.network.providerCalls;
    await h.phone.send('GET', `${FLIGHT}/inbound${ROUTE}`);
    assert.equal(h.network.providerCalls, calls);
    assert.equal((await h.phone.send('GET', `${FLIGHT}/track${ROUTE}`)).statusCode, 404);
  } finally {
    await h.close();
  }
});

test('FlightAware gives the previous flight by its id, then the path once the flight is over', async () => {
  const h = await instance({ statusProvider: 'flightaware', flightawareKey: 'fa-key' });
  try {
    let flight = faFlight();
    h.network.provider = (url) => jsonResponse(url.includes('/track') ? { positions: [{ latitude: 38.8, longitude: -9.1, altitude: 350, timestamp: at(departureAt) }] }
      : url.includes('/position') ? { last_position: { latitude: 40, longitude: -8, timestamp: at(departureAt - HOUR) } }
        : url.includes('TAP122-1') ? { flights: [faFlight({ ident_iata: 'TP122', actual_off: at(departureAt - 2 * HOUR) })] } : { flights: [flight] });
    const inbound = (await h.phone.send('GET', `${FLIGHT}/inbound${ROUTE}`)).json();
    assert.deepEqual([inbound.report.number, inbound.position.lat], ['TP122', 40]);
    // Not over yet: no path to ask for.
    assert.equal((await h.phone.send('GET', `${FLIGHT}/track${ROUTE}`)).statusCode, 404);
    h.clock.now = departureAt + 2 * HOUR;
    flight = faFlight({ actual_out: at(departureAt), actual_in: at(departureAt + HOUR) });
    const track = await h.phone.send('GET', `${FLIGHT}/track${ROUTE}`);
    assert.equal(track.statusCode, 200, track.body);
    assert.deepEqual([track.json().positions[0].altitudeFt, track.json().attribution.name], [35_000, 'FlightAware']);
  } finally {
    await h.close();
  }
});

test('an old flight is read from the history; a plan without it leaves the key in use', async () => {
  const h = await instance({ statusProvider: 'flightaware', flightawareKey: 'fa-key' }, departureAt + 40 * DAY);
  try {
    let refused = false;
    const done = faFlight({ actual_out: at(departureAt), actual_in: at(departureAt + HOUR) });
    h.network.provider = (url) => (url.includes('/history/') && refused ? jsonResponse({}, 401) : jsonResponse({ flights: [done] }));
    assert.equal((await h.phone.send('GET', FLIGHT + ROUTE)).json().report.status, 'arrived');
    assert.match(h.network.providerUrls.at(-1)!, /\/history\/flights\/TP123/);
    refused = true;
    assert.equal((await h.phone.send('GET', `/v1/flights/TP124/2026-12-24${ROUTE}`)).json().error, 'flight_not_found');
    const calls = h.network.providerCalls;
    assert.equal((await h.phone.send('GET', `/v1/flights/TP125/2026-12-24${ROUTE}`)).statusCode, 404);
    assert.equal(h.network.providerCalls, calls);
    assert.deepEqual((await h.admin.get('/api/admin/status')).json().provider.problems, []);
    // The plan was upgraded since, with the same key.
    refused = false;
    h.clock.now += 7 * HOUR;
    assert.equal((await h.phone.send('GET', `/v1/flights/TP125/2026-12-24${ROUTE}`)).statusCode, 200);
  } finally {
    await h.close();
  }
});

test('after landing, the gate time is asked for again within minutes', async () => {
  const h = await instance({ statusProvider: 'flightaware', flightawareKey: 'fa-key' }, departureAt + HOUR);
  try {
    let flight = faFlight({ actual_on: at(departureAt + 50 * MINUTE), estimated_in: at(departureAt + HOUR) });
    h.network.provider = () => jsonResponse({ flights: [flight] });
    assert.equal((await h.phone.send('GET', FLIGHT + ROUTE)).json().report.status, 'landed');
    flight = faFlight({ actual_on: at(departureAt + 50 * MINUTE), actual_in: at(departureAt + HOUR) });
    h.clock.now += 15 * MINUTE;
    assert.equal((await h.phone.send('GET', FLIGHT + ROUTE)).json().report.status, 'arrived');
    h.clock.now += 2 * HOUR;
    assert.equal((await h.phone.send('GET', FLIGHT + ROUTE)).headers['x-planar-cache'], 'HIT');
  } finally {
    await h.close();
  }
});

test('the phone is told what is used and allowed, also when the limit is reached', async () => {
  const h = await instance({ aerodataboxKey: 'adb-key', aerodataboxGateway: 'direct', providerDailyCallsPerUser: 2, providerMonthlyCalls: 0 });
  try {
    h.network.provider = () => jsonResponse(flightBody({ departureAt }));
    const url = (n: number) => `/v1/flights/TP${n}/2026-12-24${ROUTE}`;
    assert.equal((await h.phone.send('GET', url(1))).headers['x-planar-usage'], 'day=1/2, month=1');
    // From the cache: nothing is spent.
    assert.equal((await h.phone.send('GET', url(1))).headers['x-planar-usage'], 'day=1/2, month=1');
    await h.phone.send('GET', url(2));
    const refused = await h.phone.send('GET', url(3));
    assert.deepEqual([refused.statusCode, refused.headers['x-planar-usage']], [429, 'day=2/2, month=2']);
    // The day is each account's own; the month is everyone's.
    assert.deepEqual((await h.phone.send('GET', '/v1/usage')).json(), { day: { used: 2, limit: 2 }, month: { used: 2, limit: null } });
    const bob = await h.newPhone(await h.member('bob@example.org'));
    assert.deepEqual((await bob.send('GET', '/v1/usage')).json(), { day: { used: 0, limit: 2 }, month: { used: 2, limit: null } });
  } finally {
    await h.close();
  }
});

test('a phone without a valid token gets the documented refusal, not a failure of the usage header', async () => {
  const h = await instance({ aerodataboxKey: 'adb-key', aerodataboxGateway: 'direct' });
  try {
    for (const url of [FLIGHT + ROUTE, '/v1/usage']) {
      const refused = await h.app.inject({ url, headers: { authorization: 'Bearer unknown' } });
      assert.deepEqual([refused.statusCode, refused.json().error, refused.headers['x-planar-usage']], [401, 'unauthorized', undefined]);
    }
  } finally {
    await h.close();
  }
});

test('the web logbook leaves out a cancelled flight, unless it was recorded', () => {
  const data = { departure_date: '2026-12-01', dep_lat: 43.7, dep_lon: 7.2, arr_lat: 48.7, arr_lon: 2.4, cancelled_at: 5 };
  const track = { id: 't', flightId: 'f', startedAt: 1, endedAt: 2, simulated: false, summary: null, preview: [], deletedAt: null };
  const trips = (tracks: object[]) => buildTrips({ flights: [{ id: 'f', data, deletedAt: null }], tracks } as never).trips.length;
  assert.deepEqual([trips([]), trips([track])], [0, 1]);
});
