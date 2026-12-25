import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ProviderError, type StatusFetch } from '../src/flights/aerodatabox.ts';
import { fetchFlightAwareStatus, flightAwareRequest, flightAwareWindow, parseFlightAware, wallClock } from '../src/flights/flightaware.ts';

const NOW = Date.parse('2026-12-20T08:00:00Z');

const AF6 = {
  ident: 'AFR6',
  ident_iata: 'AF6',
  operator_iata: 'AF',
  operator_icao: 'AFR',
  registration: 'F-GSQA',
  aircraft_type: 'B77W',
  origin: { code: 'LFPG', code_icao: 'LFPG', code_iata: 'CDG', name: 'Charles de Gaulle', timezone: 'Europe/Paris' },
  destination: { code: 'KJFK', code_icao: 'KJFK', code_iata: 'JFK', name: 'John F Kennedy Intl', timezone: 'America/New_York' },
  scheduled_out: '2026-12-20T09:30:00Z',
  estimated_out: '2026-12-20T09:47:00Z',
  actual_out: '2026-12-20T09:49:00Z',
  scheduled_off: '2026-12-20T09:45:00Z',
  actual_off: '2026-12-20T10:05:00Z',
  scheduled_in: '2026-12-20T17:40:00Z',
  estimated_in: '2026-12-20T17:52:00Z',
  actual_in: null,
  gate_origin: 'K45',
  terminal_origin: '2E',
  gate_destination: null,
  terminal_destination: '1',
  baggage_claim: '5',
  departure_delay: 1140,
  arrival_delay: 720,
  status: 'En Route / Delayed',
  cancelled: false,
  diverted: false,
};
const YESTERDAY = { ...AF6, scheduled_out: '2026-12-19T09:30:00Z', actual_in: '2026-12-19T17:30:00Z', status: 'Arrived / Gate Arrival' };

test('wallClock converts to the airport zone and falls back to UTC', () => {
  assert.deepEqual(wallClock('2026-12-20T09:30:00Z', 'Europe/Paris'), { date: '2026-12-20', time: '10:30' });
  assert.deepEqual(wallClock('2026-12-20T03:00:00Z', 'America/New_York'), { date: '2026-12-19', time: '22:00' });
  assert.deepEqual(wallClock('2026-12-20T09:30:00Z', 'Not/AZone'), { date: '2026-12-20', time: '09:30' });
  assert.equal(wallClock('nope', 'UTC'), null);
});

test('window clamps to 10 days back and 2 days ahead, and skips dates outside', () => {
  assert.deepEqual(flightAwareWindow('2026-12-20', NOW), { start: '2026-12-19T00:00:00Z', end: '2026-12-22T00:00:00Z' });
  assert.deepEqual(flightAwareWindow('2026-12-21', NOW), { start: '2026-12-20T00:00:00Z', end: '2026-12-22T07:00:00Z' });
  assert.equal(flightAwareWindow('2026-12-30', NOW), null);
  assert.equal(flightAwareWindow('2026-12-01', NOW), null);
  assert.equal(flightAwareWindow('bad', NOW), null);
});

test('request uses the designator and the x-apikey header', () => {
  const r = flightAwareRequest(' k ', 'af 6', { start: '2026-12-19T00:00:00Z', end: '2026-12-22T00:00:00Z' });
  assert.equal(r.url, 'https://aeroapi.flightaware.com/aeroapi/flights/AF6?ident_type=designator&start=2026-12-19T00%3A00%3A00Z&end=2026-12-22T00%3A00%3A00Z');
  assert.equal(r.headers['x-apikey'], 'k');
});

test('parse picks the leg of that local date and maps times, delays and status', () => {
  const r = parseFlightAware({ flights: [YESTERDAY, AF6] }, { date: '2026-12-20', from: 'CDG', to: 'JFK' }, NOW);
  assert.ok(r);
  assert.equal(r.provider, 'flightaware');
  assert.equal(r.number, 'AF6');
  assert.equal(r.status, 'airborne');
  assert.equal(r.delayMinutes, 19);
  assert.equal(r.arrivalDelayMinutes, 12);
  assert.equal(r.departure.airport, 'LFPG');
  assert.equal(r.departure.gate, 'K45');
  assert.equal(r.departure.scheduledLocal, '10:30');
  assert.equal(r.departure.estimatedLocal, '10:49');
  assert.equal(r.departure.runwayTime.actual, '2026-12-20T10:05:00.000Z');
  assert.equal(r.arrival.baggageBelt, '5');
  assert.equal(r.arrival.estimatedLocal, '12:52');
  assert.deepEqual(r.aircraft, { registration: 'F-GSQA', modelName: 'B77W' });
});

test('parse returns null for another route or date, and rejects odd bodies', () => {
  assert.equal(parseFlightAware({ flights: [AF6] }, { date: '2026-12-20', from: 'ORY' }), null);
  assert.equal(parseFlightAware({ flights: [AF6] }, { date: '2026-12-21' }), null);
  assert.throws(() => parseFlightAware([], { date: '2026-12-20' }), ProviderError);
});

test('status: cancellation only when the text says so, diversion and arrival', () => {
  const s = (over: object) => parseFlightAware({ flights: [{ ...AF6, ...over }] }, { date: '2026-12-20' })!;
  const ground = { actual_out: null, actual_off: null };
  assert.equal(s({ ...ground, cancelled: true, status: 'Cancelled' }).status, 'cancelled');
  const untracked = s({ ...ground, cancelled: true, status: 'Unknown' });
  assert.equal(untracked.status, 'unknown');
  assert.equal(untracked.mayBeCancelled, true);
  assert.equal(s({ diverted: true }).status, 'diverted');
  assert.equal(s({ actual_in: '2026-12-20T17:50:00Z' }).status, 'arrived');
  assert.equal(s({ actual_out: null, actual_off: null, departure_delay: 0, estimated_out: null, status: 'Scheduled' }).status, 'scheduled');
});

const reply = (status: number, body: unknown = null): StatusFetch => async () => ({ status, json: async () => body });

test('fetch maps HTTP errors and skips the call for a date it cannot answer', async () => {
  const q = { key: 'k', flightNumber: 'AF6', date: '2026-12-20', now: NOW };
  await assert.rejects(fetchFlightAwareStatus(q, reply(401)), (e: ProviderError) => e.kind === 'auth');
  await assert.rejects(fetchFlightAwareStatus(q, reply(429)), (e: ProviderError) => e.kind === 'quota' && e.brief);
  await assert.rejects(fetchFlightAwareStatus(q, reply(500)), (e: ProviderError) => e.kind === 'http');
  assert.equal(await fetchFlightAwareStatus(q, reply(404)), null);
  let called = false;
  assert.equal(await fetchFlightAwareStatus({ ...q, date: '2028-01-15' }, async () => ((called = true), { status: 200, json: async () => ({ flights: [] }) })), null);
  assert.equal(called, false);
  assert.equal((await fetchFlightAwareStatus(q, reply(200, { flights: [AF6] })))?.status, 'airborne');
});

test('a flight that took off stays airborne when FlightAware stops tracking it', () => {
  const r = parseFlightAware({ flights: [{ ...AF6, cancelled: true, status: 'Result Unknown' }] }, { date: '2026-12-20' })!;
  assert.equal(r.status, 'airborne');
  assert.equal(r.mayBeCancelled, false);
});

test('runway times stand in for missing gate times', () => {
  const runwayOnly = { ...AF6, scheduled_out: null, estimated_out: null, actual_out: null, scheduled_off: '2026-12-20T09:45:00Z', estimated_off: '2026-12-20T10:20:00Z', actual_off: null, departure_delay: 2100, status: 'Scheduled / Delayed' };
  const r = parseFlightAware({ flights: [runwayOnly] }, { date: '2026-12-20' })!;
  assert.equal(r.departure.scheduledLocal, '10:45');
  assert.equal(r.departure.estimatedLocal, '11:20');
  assert.equal(r.departure.gateTime.scheduled, '2026-12-20T09:45:00.000Z');
  assert.equal(r.departure.gateTime.estimated, '2026-12-20T10:20:00.000Z');
});

test('beyond two days, the published timetable gives the local times', async () => {
  const urls: string[] = [];
  const leg = {
    ident: 'EJU6805', ident_icao: 'EJU6805', ident_iata: 'EC6805', actual_ident: null, aircraft_type: 'A320',
    origin: 'LPPR', origin_icao: 'LPPR', origin_iata: 'OPO', destination: 'LFMN', destination_icao: 'LFMN', destination_iata: 'NCE',
    scheduled_out: '2027-01-03T10:00:00Z', scheduled_in: '2027-01-03T12:20:00Z',
  };
  const get: StatusFetch = async (url) => {
    urls.push(url);
    const body = url.includes('/schedules/') ? { scheduled: [{ ...leg, scheduled_out: '2027-01-02T10:00:00Z' }, leg] }
      : { timezone: url.endsWith('/LPPR') ? 'Europe/Lisbon' : 'Europe/Paris' };
    return { status: 200, json: async () => body };
  };
  const q = { key: 'k', flightNumber: 'U2 6805', date: '2027-01-03', from: 'OPO', to: 'NCE', now: NOW };
  const r = await fetchFlightAwareStatus(q, get);
  assert.ok(r);
  assert.equal(urls[0], 'https://aeroapi.flightaware.com/aeroapi/schedules/2027-01-02T10%3A00%3A00Z/2027-01-04T12%3A00%3A00Z?origin=OPO&destination=NCE&flight_number=6805');
  assert.deepEqual([r.number, r.status, r.departure.iata, r.departure.scheduledLocal, r.arrival.scheduledLocal], ['U26805', 'scheduled', 'OPO', '10:00', '13:20']);
  assert.equal(r.departure.gateTime.scheduled, '2027-01-03T10:00:00.000Z');
  // The time zones are known now.
  await fetchFlightAwareStatus(q, get);
  assert.equal(urls.length, 4);
  assert.equal(await fetchFlightAwareStatus(q, reply(200, { scheduled: [] })), null);
  await assert.rejects(fetchFlightAwareStatus(q, reply(429)), (e: ProviderError) => e.kind === 'quota');
});
