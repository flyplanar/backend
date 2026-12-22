import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkFlight } from '../src/backup.ts';
import { startInstance } from './harness.ts';
import { convertFlightLog, readImportFile, type AirportFile } from '../web/src/flight-import.ts';

const airports = JSON.parse(readFileSync(new URL('../web/src/airports.json', import.meta.url), 'utf8')) as AirportFile;
type Row = Record<string, unknown> & { id: string };
const convert = (text: string, existing: Parameters<typeof convertFlightLog>[2] = []) => {
  const { flights, skipped } = convertFlightLog(text, airports, existing, 1000);
  return { flights: flights as Row[], skipped };
};

const FLIGHTY = 'Date,Airline,Flight,From,To,Canceled,Diverted To,Gate Departure (Scheduled),Gate Departure (Actual),Gate Arrival (Scheduled),Gate Arrival (Actual),Aircraft Type Name,Seat';
const AIRTRAIL = 'date,departure,arrival,duration,flightNumber,aircraftReg,departureScheduled,arrivalScheduled,datePrecision,from,to,aircraft,airline,seatNumber,flightReason';

test('reads Flighty times at each airport, whatever the time zone of the browser', () => {
  const { flights } = convert(`${FLIGHTY}\n2025-04-05,AFR,186,CDG,HND,false,,2025-04-05T09:30,2025-04-05T09:31,2025-04-06T05:55,2025-04-06T05:48,Boeing 777,12A`);
  const { id, ...row } = flights[0]!;
  assert.match(id, /^import-[0-9a-f]{32}$/);
  assert.deepEqual(row, {
    carrier: 'AFR', number: '186', departure_date: '2025-04-05', departure_at: Date.parse('2025-04-05T07:31:00Z'), duration_min: 797,
    dep_ident: 'LFPG', dep_code: 'CDG', dep_name: 'Charles de Gaulle International Airport', dep_lat: row.dep_lat, dep_lon: row.dep_lon,
    arr_ident: 'RJTT', arr_code: 'HND', arr_name: 'Tokyo Haneda International Airport', arr_lat: row.arr_lat, arr_lon: row.arr_lon,
    seat: '12A', source: 'import:flighty', created_at: 1000, updated_at: 1000, airline_name: null, aircraft_type: 'Boeing 777',
    external_key: 'FLIGHTY|2025-04-05|LFPG|RJTT|AFR186|12A',
  });
  assert.doesNotThrow(() => checkFlight({ id, revision: 'r', data: flights[0] }));
});

test('reads AirTrail airport names, UTC times and short airline codes', () => {
  const { flights, skipped } = convert([
    AIRTRAIL,
    // 21:54 the day before in New York.
    '2023-11-05,2023-11-05T01:54:00.000+00:00,2023-11-05T08:32:00.000+00:00,23880,AA106,,,,day,John F. Kennedy Intl.,London Heathrow Airport,,American Airlines,,',
    '2026-08-16,2026-08-16T08:44:00.000+00:00,2026-08-16T10:45:00.000+00:00,7260,U21612,,,,day,Francisco de Sá Carneiro Airport,"Nice-Côte d\'Azur Airport",,easyJet,,',
    '2026-08-17,,,7260,U21613,,,,day,Alexandria Intl.,Geneva Intl.,,easyJet,,',
  ].join('\n'));
  assert.deepEqual(flights.map((f) => [f.departure_date, f.carrier, f.number, f.dep_code, f.arr_code, f.duration_min]), [
    ['2023-11-04', 'AA', '106', 'JFK', 'LHR', 398],
    ['2026-08-16', 'U2', '1612', 'OPO', 'NCE', 121],
  ]);
  // Two airports have this name: the other flights are still added.
  assert.equal(skipped, 1);
});

test('adds a flight once, even from another app or with another code for the airline', () => {
  const flighty = `${FLIGHTY}\n2026-08-16,EZY,1612,OPO,NCE,false,,2026-08-16T09:35,2026-08-16T09:44,2026-08-16T12:45,2026-08-16T12:45,,`;
  const airtrail = `${AIRTRAIL}\n2026-08-16,2026-08-16T08:44:00.000+00:00,2026-08-16T10:45:00.000+00:00,7260,U21612,,,,day,Francisco de Sá Carneiro Airport,"Nice-Côte d'Azur Airport",,easyJet,,`;
  const first = convert(flighty);
  assert.equal(first.flights[0]!.duration_min, 121);
  assert.equal(first.flights[0]!.id, convert(flighty).flights[0]!.id);
  assert.deepEqual(convert(airtrail, first.flights as never), { flights: [], skipped: 1 });
  assert.equal(convert(airtrail.replace('U21612', 'U21614'), first.flights as never).flights.length, 1);
});

test('tells a Planar file from the others', async () => {
  const never = () => Promise.reject(new Error('no airport needed'));
  const planar = await readImportFile(new Blob(['{"formatVersion":1,"flights":[{"id":"a"}],"tracks":[]}']), never, []);
  assert.deepEqual(planar, { formatVersion: 1, flights: [{ id: 'a' }], tracks: [], skipped: 0 });
  await assert.rejects(readImportFile(new Blob(['hello']), async () => airports, []), { code: 'invalid_import' });
  await assert.rejects(readImportFile(new Blob(['{"flights":']), never, []), { code: 'invalid_import' });
});

test('saves the converted flights on the instance, and only once', async () => {
  const { app, admin } = await startInstance();
  const { flights } = convert(`${FLIGHTY}\n2026-08-16,EZY,1612,OPO,NCE,false,,2026-08-16T09:35,,2026-08-16T12:45,,,`);
  const send = async () => (await admin.post('/api/import', { formatVersion: 1, flights, tracks: [] })).json();
  assert.deepEqual(await send(), { flights: 1, tracks: 0, skipped: 0 });
  assert.deepEqual(await send(), { flights: 0, tracks: 0, skipped: 1 });
  await app.close();
});
