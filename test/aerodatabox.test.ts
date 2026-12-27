import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aeroDataBoxRequest, fetchAeroDataBoxStatus, normaliseTime, parseAeroDataBox, ProviderError, type StatusFetch } from '../src/flights/aerodatabox.ts';

const AF6 = {
  number: 'AF 6',
  status: 'Departed',
  codeshareStatus: 'IsOperator',
  isCargo: false,
  lastUpdatedUtc: '2026-12-20 09:41Z',
  airline: { name: 'Air France', iata: 'AF', icao: 'AFR' },
  aircraft: { reg: 'F-GSQA', model: 'Boeing 777-300ER' },
  departure: {
    airport: { icao: 'LFPG', iata: 'CDG', name: 'Paris Charles de Gaulle' },
    scheduledTime: { utc: '2026-12-20 09:30Z', local: '2026-12-20 10:30+01:00' },
    revisedTime: { utc: '2026-12-20 09:47Z', local: '2026-12-20 10:47+01:00' },
    runwayTime: { utc: '2026-12-20 10:05Z', local: '2026-12-20 11:05+01:00' },
    terminal: '2E',
    gate: 'K45',
    checkInDesk: null,
    quality: ['Basic', 'Live'],
  },
  arrival: {
    airport: { icao: 'KJFK', iata: 'JFK', name: 'New York John F Kennedy' },
    scheduledTime: { utc: '2026-12-20 17:40Z', local: '2026-12-20 12:40-05:00' },
    predictedTime: { utc: '2026-12-20 17:52Z', local: '2026-12-20 12:52-05:00' },
    terminal: '1',
    baggageBelt: '',
    quality: ['Basic'],
  },
};

test('normaliseTime accepts AeroDataBox date formats', () => {
  assert.equal(normaliseTime('2026-12-20 09:30Z'), '2026-12-20T09:30:00.000Z');
  assert.equal(normaliseTime('2026-12-20 10:30+01:00'), '2026-12-20T09:30:00.000Z');
  assert.equal(normaliseTime(''), null);
  assert.equal(normaliseTime('soon'), null);
});

test('parseAeroDataBox maps status, times, gates and delay', () => {
  const r = parseAeroDataBox([AF6], {}, 1)!;
  assert.equal(r.status, 'departed');
  assert.equal(r.number, 'AF 6');
  assert.equal(r.departure.iata, 'CDG');
  assert.equal(r.departure.gate, 'K45');
  assert.equal(r.departure.scheduledLocal, '10:30');
  assert.equal(r.departure.estimatedLocal, '10:47');
  assert.equal(r.departure.gateTime.actual, '2026-12-20T09:47:00.000Z');
  assert.equal(r.departure.runwayTime.actual, '2026-12-20T10:05:00.000Z');
  assert.equal(r.arrival.estimatedLocal, '12:52');
  assert.equal(r.arrival.gateTime.actual, null);
  assert.equal(r.arrival.baggageBelt, null);
  assert.equal(r.delayMinutes, 17);
  assert.equal(r.arrivalDelayMinutes, 12);
  assert.equal(r.mayBeCancelled, false);
  assert.deepEqual(r.aircraft, { registration: 'F-GSQA', modelName: 'Boeing 777-300ER', icao24: null });
  assert.equal(r.updatedAt, '2026-12-20T09:41:00.000Z');
});

test('parseAeroDataBox picks the leg matching the route and the operator', () => {
  const leg2 = { ...AF6, departure: { ...AF6.arrival, airport: { icao: 'KJFK', iata: 'JFK', name: 'JFK' } }, arrival: { ...AF6.departure, airport: { icao: 'KBOS', iata: 'BOS', name: 'Boston' } } };
  const codeshare = { ...AF6, codeshareStatus: 'IsCodeshared', status: 'Delayed' };
  assert.equal(parseAeroDataBox([leg2, AF6], { from: 'CDG', to: 'JFK' })!.arrival.iata, 'JFK');
  assert.equal(parseAeroDataBox([leg2, AF6], { from: 'KJFK' })!.arrival.iata, 'BOS');
  assert.equal(parseAeroDataBox([codeshare, AF6])!.status, 'departed');
  assert.equal(parseAeroDataBox([AF6], { from: 'NCE' }), null);
  const uncertain = parseAeroDataBox([{ ...AF6, status: 'CanceledUncertain' }])!;
  assert.equal(uncertain.status, 'unknown');
  assert.equal(uncertain.mayBeCancelled, true);
  assert.equal(parseAeroDataBox([{ ...AF6, status: 'Canceled' }])!.status, 'cancelled');
  assert.throws(() => parseAeroDataBox({ message: 'nope' }), ProviderError);
});

test('aeroDataBoxRequest builds the gateway URL and headers', () => {
  const r = aeroDataBoxRequest('rapidapi', ' k3y ', 'af 6', '2026-12-20');
  assert.equal(r.url, 'https://aerodatabox.p.rapidapi.com/flights/number/AF6/2026-12-20?withAircraftImage=false&withLocation=false&dateLocalRole=Departure');
  assert.equal(r.headers['X-RapidAPI-Key'], 'k3y');
  assert.equal(r.headers['X-RapidAPI-Host'], 'aerodatabox.p.rapidapi.com');
  assert.equal(aeroDataBoxRequest('apimarket', 'k', 'AF6', '2026-12-20').headers['x-api-market-key'], 'k');
  assert.equal(aeroDataBoxRequest('direct', 'k', 'AF6', '2026-12-20').headers['X-Api-Key'], 'k');
});

test('fetchAeroDataBoxStatus maps HTTP outcomes', async () => {
  const reply = (status: number, body: unknown = []): StatusFetch => async () => ({ status, json: async () => body });
  const opts = { gateway: 'direct' as const, key: 'k', flightNumber: 'AF6', date: '2026-12-20' };
  assert.equal((await fetchAeroDataBoxStatus(opts, reply(200, [AF6])))?.status, 'departed');
  assert.equal(await fetchAeroDataBoxStatus(opts, reply(204)), null);
  await assert.rejects(fetchAeroDataBoxStatus(opts, reply(401)), (e: ProviderError) => e.kind === 'auth');
  await assert.rejects(fetchAeroDataBoxStatus(opts, reply(429)), (e: ProviderError) => e.kind === 'quota');
  await assert.rejects(fetchAeroDataBoxStatus(opts, reply(500)), (e: ProviderError) => e.kind === 'http');
});
