import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ProviderError, type StatusFetch } from '../src/flights/aerodatabox.ts';
import { airLabsRequest, fetchAirLabsStatus, parseAirLabs } from '../src/flights/airlabs.ts';

const U2 = {
  response: {
    flight_iata: 'U26806',
    flight_icao: 'EZY6806',
    airline_iata: 'U2',
    airline_icao: 'EZY',
    reg_number: 'G-UZHA',
    aircraft_icao: 'A20N',
    dep_iata: 'NCE',
    dep_icao: 'LFMN',
    dep_terminal: '2',
    dep_gate: 'B12',
    dep_time: '2026-12-20 14:05',
    dep_time_utc: '2026-12-20 13:05',
    dep_estimated: '2026-12-20 14:30',
    dep_estimated_utc: '2026-12-20 13:30',
    arr_iata: 'OPO',
    arr_icao: 'LPPR',
    arr_terminal: null,
    arr_gate: null,
    arr_baggage: '3',
    arr_time: '2026-12-20 15:20',
    arr_time_utc: '2026-12-20 15:20',
    dep_delayed: 25,
    arr_delayed: 18,
    status: 'scheduled',
    updated: 1797771600,
  },
};

test('request uses flight_iata or flight_icao and the api_key parameter', () => {
  assert.equal(airLabsRequest(' k&1 ', 'u2 6806').url, 'https://airlabs.co/api/v9/flight?flight_iata=U26806&api_key=k%261');
  assert.match(airLabsRequest('k', 'EZY6806').url, /flight_icao=EZY6806/);
});

test('parse maps a delayed scheduled flight', () => {
  const r = parseAirLabs(U2, { date: '2026-12-20', from: 'NCE', to: 'LPPR' }, 0);
  assert.ok(r);
  assert.equal(r.provider, 'airlabs');
  assert.equal(r.status, 'delayed');
  assert.equal(r.delayMinutes, 25);
  assert.equal(r.departure.gate, 'B12');
  assert.equal(r.departure.scheduledLocal, '14:05');
  assert.equal(r.departure.estimatedLocal, '14:30');
  assert.equal(r.departure.gateTime.estimated, '2026-12-20T13:30:00.000Z');
  assert.equal(r.arrival.baggageBelt, '3');
  assert.equal(r.updatedAt, new Date(1797771600 * 1000).toISOString());
});

test('parse ignores the closest flight of another day or route', () => {
  assert.equal(parseAirLabs(U2, { date: '2026-12-21' }), null);
  assert.equal(parseAirLabs(U2, { date: '2026-12-20', from: 'CDG' }), null);
  assert.equal(parseAirLabs({ response: null }, { date: '2026-12-20' }), null);
  assert.equal(parseAirLabs({ response: { ...U2.response, status: 'en-route' } }, { date: '2026-12-20' })?.status, 'airborne');
});

test('parse maps error codes', () => {
  const err = (code: string) => ({ error: { code, message: code } });
  assert.throws(() => parseAirLabs(err('unknown_api_key'), { date: '2026-12-20' }), (e: ProviderError) => e.kind === 'auth');
  assert.throws(() => parseAirLabs(err('month_limit_exceeded'), { date: '2026-12-20' }), (e: ProviderError) => e.kind === 'quota' && !e.brief);
  assert.throws(() => parseAirLabs(err('minute_limit_exceeded'), { date: '2026-12-20' }), (e: ProviderError) => e.kind === 'quota' && e.brief);
  assert.throws(() => parseAirLabs(err('internal_error'), { date: '2026-12-20' }), (e: ProviderError) => e.kind === 'http');
  assert.equal(parseAirLabs(err('not_found'), { date: '2026-12-20' }), null);
  assert.throws(() => parseAirLabs('x', { date: '2026-12-20' }), ProviderError);
});

test('fetch maps HTTP statuses', async () => {
  const reply = (status: number, body: unknown = null): StatusFetch => async () => ({ status, json: async () => body });
  const q = { key: 'k', flightNumber: 'U26806', date: '2026-12-20' };
  await assert.rejects(fetchAirLabsStatus(q, reply(401)), (e: ProviderError) => e.kind === 'auth');
  await assert.rejects(fetchAirLabsStatus(q, reply(429)), (e: ProviderError) => e.kind === 'quota');
  assert.equal((await fetchAirLabsStatus(q, reply(200, U2)))?.number, 'U26806');
});

test('actual times win over estimates', () => {
  const landed = { response: { ...U2.response, status: 'landed', arr_estimated: null, arr_estimated_utc: null, arr_actual: '2026-12-20 15:41', arr_actual_utc: '2026-12-20 15:41' } };
  const r = parseAirLabs(landed, { date: '2026-12-20' })!;
  assert.equal(r.status, 'landed');
  assert.equal(r.arrival.estimatedLocal, '15:41');
  assert.equal(r.arrival.gateTime.actual, '2026-12-20T15:41:00.000Z');
});

test('an error body sent with an HTTP error keeps its precise meaning', async () => {
  const reply = (status: number, body: unknown): StatusFetch => async () => ({ status, json: async () => body });
  const q = { key: 'k', flightNumber: 'U26806', date: '2026-12-20' };
  await assert.rejects(fetchAirLabsStatus(q, reply(400, { error: { code: 'month_limit_exceeded' } })), (e: ProviderError) => e.kind === 'quota');
  assert.equal(await fetchAirLabsStatus(q, reply(404, { error: { code: 'not_found' } })), null);
  await assert.rejects(fetchAirLabsStatus(q, reply(500, null)), (e: ProviderError) => e.kind === 'http');
});
