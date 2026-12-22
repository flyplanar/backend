import { ApiError, type FlightData } from './api.ts';
import { matchAirportName } from './flight-log/airport-name.ts';
import { FlightLogImportError, importedFlightKey, readFlightLog, type ImportedFlightLog } from './flight-log/flight-log-import.ts';
import { decodeImportBytes, ImportTextError } from './flight-log/import-text.ts';
import { parseFlightNumber } from './flight-log/flight-time.ts';

export interface ImportDocument {
  formatVersion: unknown;
  flights: unknown[];
  tracks: unknown[];
  skipped: number;
}

/** airports.json: scripts/build-airports.mjs writes it. */
export interface AirportFile {
  zones: string[];
  airports: [ident: string, iata: string, icao: string, name: string, lat: number, lon: number, zone: number, scheduled: number][];
}

interface Airport {
  ident: string;
  code: string;
  name: string;
  lat: number;
  lon: number;
  zone: string;
  scheduled: boolean;
}

/** A row of the app's `flights` table: a phone only restores complete rows. */
type FlightRow = FlightData & {
  id: string; dep_ident: string; arr_ident: string; source: string; external_key: string; created_at: number; updated_at: number;
};

function airportFinder({ zones, airports }: AirportFile): (code: string, name: string | null | undefined) => Airport | null {
  const all = airports.map(([ident, iata, icao, name, lat, lon, zone, scheduled]): Airport =>
    ({ ident, code: iata || icao || ident, name, lat, lon, zone: zones[zone] ?? 'UTC', scheduled: scheduled === 1 }));
  const byCode = new Map<string, Airport>();
  const add = (code: string, airport: Airport) => {
    if (code && !byCode.has(code)) byCode.set(code, airport);
  };
  all.forEach((airport, i) => add(airports[i]![2], airport));
  for (const airport of all) add(airport.ident, airport);
  all.forEach((airport, i) => add(airports[i]![1], airport));
  const byName = new Map<string, Airport | null>();
  return (code, name) => {
    const found = byCode.get(code.toUpperCase());
    if (found || !name) return found ?? null;
    if (!byName.has(name)) byName.set(name, matchAirportName(name, all));
    return byName.get(name)!;
  };
}

const formats = new Map<string, Intl.DateTimeFormat>();

/** The clock of a time zone at an instant, written as if it were UTC. */
function wallClock(instant: number, timeZone: string): number {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    formats.set(timeZone, format);
  }
  const part = Object.fromEntries(format.formatToParts(instant).map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(part.year!, part.month! - 1, part.day, part.hour, part.minute);
}

/** The instant when the clocks of an airport show this date and time. */
function instantAt(date: string, time: string, timeZone: string): number | null {
  const target = Date.parse(`${date}T${time.slice(0, 5)}:00Z`);
  if (!Number.isFinite(target)) return null;
  let instant = target;
  for (let i = 0; i < 3; i += 1) {
    const gap = target - wallClock(instant, timeZone);
    if (gap === 0) break;
    instant += gap;
  }
  return instant;
}

const nextDay = (date: string) => new Date(Date.parse(`${date}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** The same file gives the same ids, so sending it again after a failure adds nothing twice. No crypto.subtle over HTTP. */
function stableId(key: string): string {
  const hashes = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35].map((seed, slot) => {
    let hash = seed;
    for (let i = 0; i < key.length; i += 1) hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193 + slot * 2) >>> 0;
    return hash.toString(16).padStart(8, '0');
  });
  return `import-${hashes.join('')}`;
}

function flightRow(flight: ImportedFlightLog, from: Airport, to: Airport, now: number): FlightRow {
  let departureAt = flight.departureAt;
  let date = flight.departureDate;
  // The logbook shows the day at the departure airport, not the one in UTC.
  if (departureAt !== null) date = new Date(wallClock(departureAt, from.zone)).toISOString().slice(0, 10);
  else if (flight.departureLocalTime) departureAt = instantAt(date, flight.departureLocalTime, from.zone);

  let minutes = flight.durationMinutes;
  if (minutes === null && departureAt !== null && flight.arrivalLocalTime) {
    // Without an arrival date, an arrival time earlier than the departure means the next day.
    const wraps = flight.departureLocalTime !== null && flight.arrivalLocalTime <= flight.departureLocalTime;
    const arrivalAt = instantAt(flight.arrivalDateLocal ?? (wraps ? nextDay(date) : date), flight.arrivalLocalTime, to.zone);
    if (arrivalAt !== null && arrivalAt > departureAt) minutes = Math.round((arrivalAt - departureAt) / 60_000);
  }

  const parsed = parseFlightNumber(flight.flightNumber ?? '');
  const key = importedFlightKey({ ...flight, departureDate: date }, from.ident, to.ident);
  return {
    id: stableId(key),
    carrier: parsed?.carrier ?? null,
    number: parsed?.number ?? flight.flightNumber,
    departure_date: date,
    dep_ident: from.ident, dep_code: from.code, dep_name: from.name, dep_lat: from.lat, dep_lon: from.lon,
    arr_ident: to.ident, arr_code: to.code, arr_name: to.name, arr_lat: to.lat, arr_lon: to.lon,
    seat: flight.seat,
    source: `import:${flight.source}`,
    created_at: now,
    updated_at: now,
    airline_name: flight.airline,
    aircraft_type: flight.aircraftType,
    duration_min: minutes,
    departure_at: departureAt,
    external_key: key,
  };
}

/** Turns a flight log of another app into rows, without the flights that are already in the logbook. */
export function convertFlightLog(text: string, airports: AirportFile, existing: readonly FlightData[], now = Date.now()): ImportDocument {
  const { flights, unread } = readFlightLog(text);
  const find = airportFinder(airports);
  // Codes for one airline differ between files (EZY 1612, U2 1612): the number, the route and the day are enough.
  const route = (flight: FlightData) => [flight.departure_date, flight.dep_code, flight.arr_code].join('|');
  const known = new Map<string, (string | null)[]>();
  const remember = (flight: FlightData) => {
    known.set(route(flight), [...(known.get(route(flight)) ?? []), flight.number]);
  };
  existing.forEach(remember);
  const rows: FlightRow[] = [];
  for (const flight of flights) {
    const from = find(flight.from, flight.departureAirportName);
    const to = find(flight.to, flight.arrivalAirportName);
    if (!from || !to) continue;
    const row = flightRow(flight, from, to, now);
    if (known.get(route(row))?.some((number) => !number || !row.number || number === row.number)) continue;
    remember(row);
    rows.push(row);
  }
  return { formatVersion: 1, flights: rows, tracks: [], skipped: unread + flights.length - rows.length };
}

/** Reads a Planar data file, or a flight log from Flighty, AirTrail, myFlightradar24, OpenFlights or App in the Air. */
export async function readImportFile(file: Blob, loadAirports: () => Promise<AirportFile>, existing: readonly FlightData[]): Promise<ImportDocument> {
  try {
    // A Planar file holds years of tracks: the size limit of flight logs is not for it.
    if (/^\uFEFF?\s*\{/.test(await file.slice(0, 64).text())) {
      const data = JSON.parse(await file.text());
      if (Array.isArray(data.flights) && Array.isArray(data.tracks)) return { formatVersion: data.formatVersion ?? null, flights: data.flights, tracks: data.tracks, skipped: 0 };
    }
    const text = decodeImportBytes(new Uint8Array(await file.arrayBuffer()));
    return convertFlightLog(text, await loadAirports(), existing);
  } catch (error) {
    if (error instanceof FlightLogImportError || error instanceof ImportTextError || error instanceof SyntaxError) throw new ApiError(400, 'invalid_import', error.message);
    throw error;
  }
}
