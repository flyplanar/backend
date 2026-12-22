import { parseFlightNumber } from './flight-time.ts';
import { assertImportTextSize, MAX_IMPORTED_CELLS_PER_RECORD, MAX_IMPORTED_RAW_RECORDS, parseUtcTimestamp } from './import-text.ts';

/** Pure importers for user-owned flight diary files. No third-party data is bundled. */
export type FlightLogSource = 'flightradar24' | 'openflights' | 'app-in-the-air' | 'flighty' | 'airtrail';

export interface ImportedFlightLog {
  source: FlightLogSource;
  departureDate: string;
  departureAt: number | null;
  departureLocalTime: string | null;
  /** Local arrival date when the file gives it; null means "same day, or the next one if the time wraps". */
  arrivalDateLocal: string | null;
  arrivalLocalTime: string | null;
  from: string;
  to: string;
  /** AirTrail's CSV has airport names instead of codes. */
  departureAirportName?: string | null;
  arrivalAirportName?: string | null;
  airline: string | null;
  flightNumber: string | null;
  aircraftType: string | null;
  durationMinutes: number | null;
  seat: string | null;
}

export class FlightLogImportError extends Error {
  override name = 'FlightLogImportError';
}

export const MAX_IMPORTED_FLIGHTS = 100_000;
const MAX_FLIGHT_DURATION_MINUTES = 7 * 24 * 60;

type Delimiter = ',' | ';' | '\t';

function parseRows(text: string, delimiter: Delimiter, maxRows: number): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let quoteClosed = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
        quoteClosed = true;
      }
      else cell += ch;
    } else if (ch === '"' && cell.length === 0) quoted = true;
    else if (ch === '"') throw new FlightLogImportError('unexpected quote in CSV field');
    else if (ch === delimiter) {
      if (row.length >= MAX_IMPORTED_CELLS_PER_RECORD) throw new FlightLogImportError(`more than ${MAX_IMPORTED_CELLS_PER_RECORD} columns in a CSV row`);
      row.push(cell.trim());
      cell = '';
      quoteClosed = false;
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      if (row.length >= MAX_IMPORTED_CELLS_PER_RECORD) throw new FlightLogImportError(`more than ${MAX_IMPORTED_CELLS_PER_RECORD} columns in a CSV row`);
      row.push(cell.trim());
      if (row.some(Boolean)) {
        if (rows.length >= maxRows) throw new FlightLogImportError(`more than ${MAX_IMPORTED_FLIGHTS} flights`);
        rows.push(row);
      }
      row = [];
      cell = '';
      quoteClosed = false;
    } else if (quoteClosed && !/\s/.test(ch)) throw new FlightLogImportError('unexpected character after quoted field');
    else cell += ch;
  }
  if (quoted) throw new FlightLogImportError('unterminated quoted field');
  if (row.length >= MAX_IMPORTED_CELLS_PER_RECORD) throw new FlightLogImportError(`more than ${MAX_IMPORTED_CELLS_PER_RECORD} columns in a CSV row`);
  row.push(cell.trim());
  if (row.some(Boolean)) {
    if (rows.length >= maxRows) throw new FlightLogImportError(`more than ${MAX_IMPORTED_FLIGHTS} flights`);
    rows.push(row);
  }
  return rows;
}

function chooseDelimiter(text: string, start: number, end: number): Delimiter {
  let quoted = false;
  const counts: Record<Delimiter, number> = { ',': 0, ';': 0, '\t': 0 };
  for (let i = start; i < end; i++) {
    const ch = text[i]!;
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch in counts) counts[ch as Delimiter]++;
  }
  return (Object.keys(counts) as Delimiter[]).sort((a, b) => counts[b] - counts[a])[0] ?? ',';
}

/** Count physical records before creating any row arrays, including blank and malformed rows. */
function assertRawLineLimit(text: string): void {
  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '\r') {
      lines++;
      if (text[i + 1] === '\n') i++;
    } else if (ch === '\n') lines++;
    if (lines > MAX_IMPORTED_RAW_RECORDS) {
      throw new FlightLogImportError(`more than ${MAX_IMPORTED_RAW_RECORDS} raw CSV lines`);
    }
  }
}

function firstNonEmptyLineRange(text: string): [number, number] | null {
  let start = 0;
  while (start < text.length) {
    let end = start;
    while (end < text.length && text[end] !== '\r' && text[end] !== '\n') end++;
    let nonWhitespace = false;
    for (let i = start; i < end; i++) {
      if (!/\s/.test(text[i]!)) {
        nonWhitespace = true;
        break;
      }
    }
    if (nonWhitespace) return [start, end];
    if (end < text.length && text[end] === '\r' && text[end + 1] === '\n') end++;
    start = end + 1;
  }
  return null;
}

const norm = (value: string) => value.replace(/^\uFEFF/, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const missing = (value: string | undefined) => !value || /^(?:-|none|null|n\/?a|unknown)$/i.test(value.trim());
const clean = (value: string | undefined) => missing(value) ? null : value!.trim();

function field(headers: readonly string[], aliases: readonly string[]): number {
  for (const alias of aliases) {
    const i = headers.findIndex((header) => {
      const actual = norm(header);
      const expected = norm(alias);
      return actual === expected || actual.startsWith(`${expected} `);
    });
    if (i >= 0) return i;
  }
  return -1;
}

function airportCode(value: string | undefined): string | null {
  if (!value) return null;
  const candidates = value.toUpperCase().match(/\b[A-Z0-9]{3,4}\b/g);
  return candidates?.[0] ?? null;
}

function parseDate(value: string | undefined): { date: string; at: number | null; localTime: string | null } | null {
  const raw = value?.trim();
  if (!raw) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(raw);
  if (match) {
    const y = Number(match[1]);
    const m = Number(match[2]);
    const d = Number(match[3]);
    const check = new Date(Date.UTC(y, m - 1, d));
    if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return null;
    const hasOffset = Boolean(match[8]);
    if (match[4]) {
      const hour = Number(match[4]);
      const minute = Number(match[5]);
      const second = Number(match[6] ?? 0);
      if (hour > 23 || minute > 59 || second > 59) return null;
      if (hasOffset) {
        const absolute = raw.replace(' ', 'T');
        const at = parseUtcTimestamp(absolute);
        return at === null ? null : { date: `${match[1]}-${match[2]}-${match[3]}`, at, localTime: null };
      }
    }
    return {
      date: `${match[1]}-${match[2]}-${match[3]}`,
      at: null,
      localTime: match[4] && !hasOffset ? `${match[4]}:${match[5]}` : null,
    };
  }
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw);
  const eu = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(raw);
  if (us || eu) {
    const m = Number((us ?? eu)![1]);
    const d = Number((us ?? eu)![2]);
    const y = Number((us ?? eu)![3]);
    const date = new Date(Date.UTC(y, m - 1, d));
    if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
    return { date: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`, at: null, localTime: null };
  }
  if (/^\d{4}$/.test(raw)) return { date: `${raw}-01-01`, at: null, localTime: null };
  return null;
}

function duration(value: string | undefined): number | null {
  if (!value) return null;
  const hoursMinutes = /^(\d{1,3}):(\d{2})$/.exec(value.trim());
  if (hoursMinutes) {
    const minutes = Number(hoursMinutes[2]);
    const total = Number(hoursMinutes[1]) * 60 + minutes;
    return minutes <= 59 && total <= MAX_FLIGHT_DURATION_MINUTES ? total : null;
  }
  const numeric = /^(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hours?)$/i.exec(value.trim());
  if (!numeric) return null;
  const total = Math.round(Number(numeric[1]) * 60);
  return Number.isSafeInteger(total) && total >= 0 && total <= MAX_FLIGHT_DURATION_MINUTES ? total : null;
}

function rowFlight(
  row: readonly string[],
  columns: { date: number; from: number; to: number; airline: number; number: number; aircraft: number; duration: number; seat: number; departureTime?: number; arrivalTime?: number },
  source: FlightLogSource,
): ImportedFlightLog | null {
  const when = parseDate(row[columns.date]);
  const from = airportCode(row[columns.from]);
  const to = airportCode(row[columns.to]);
  if (!when || !from || !to) return null;
  const airline = clean(row[columns.airline]);
  const rawNumber = clean(row[columns.number]);
  const numberWithCarrier = /^([A-Z0-9]{2,3})\s*[- ]?\s*(\d{1,5}[A-Z]?)$/i.exec(rawNumber ?? '');
  return {
    source,
    departureDate: when.date,
    departureAt: when.at,
    departureLocalTime: when.localTime,
    arrivalDateLocal: null,
    arrivalLocalTime: null,
    from,
    to,
    airline,
    flightNumber: numberWithCarrier ? numberWithCarrier[0].replace(/[\s-]/g, '').toUpperCase() : rawNumber,
    aircraftType: clean(row[columns.aircraft]),
    durationMinutes: duration(row[columns.duration]),
    seat: clean(row[columns.seat]),
  };
}

function parseHeaderFile(rows: string[][], source: 'flightradar24' | 'openflights'): ImportedFlightLog[] {
  const header = rows[0]!.map((cell) => norm(cell));
  const columns = {
    date: field(header, ['date', 'departure date']),
    from: field(header, ['from', 'origin', 'departure airport', 'departure']),
    to: field(header, ['to', 'destination', 'arrival airport', 'arrival']),
    airline: field(header, ['airline', 'carrier', 'company']),
    number: field(header, ['flight number', 'flight_number', 'flight code', 'number']),
    aircraft: field(header, ['aircraft', 'aircraft type', 'plane']),
    duration: field(header, ['duration', 'flight time']),
    seat: field(header, ['seat', 'seat number']),
    departureTime: field(header, ['dep time', 'departure time', 'departure time local']),
    arrivalTime: field(header, ['arr time', 'arrival time', 'arrival time local']),
  };
  if (columns.date < 0 || columns.from < 0 || columns.to < 0) {
    throw new FlightLogImportError(`${source} CSV needs date, origin and destination columns`);
  }
  return rows.slice(1).map((row) => {
    const flight = rowFlight(row, columns, source);
    if (!flight) return null;
    if (!flight.departureLocalTime && columns.departureTime >= 0) {
      const time = row[columns.departureTime]?.trim();
      if (time && /^\d{1,2}:\d{2}(?::\d{2})?$/.test(time)) flight.departureLocalTime = time;
    }
    if (flight.departureLocalTime) {
      const time = flight.departureLocalTime.split(':').map(Number);
      if (time.length === 2) flight.departureLocalTime = `${String(time[0]).padStart(2, '0')}:${String(time[1]).padStart(2, '0')}`;
    }
    if (columns.arrivalTime >= 0) {
      const time = row[columns.arrivalTime]?.trim();
      if (time && /^\d{1,2}:\d{2}(?::\d{2})?$/.test(time)) {
        const parts = time.split(':').map(Number);
        flight.arrivalLocalTime = `${String(parts[0]).padStart(2, '0')}:${String(parts[1]).padStart(2, '0')}`;
      }
    }
    return flight;
  }).filter((flight): flight is ImportedFlightLog => flight !== null);
}

const FLIGHTY_REQUIRED = ['date', 'airline', 'flight', 'from', 'to', 'canceled', 'gate departure scheduled'];

/**
 * Flighty's CSV export. Airlines are ICAO codes ("AFR") and every time is the local wall-clock
 * time at its airport ("2025-04-05T06:05"); actual times are preferred to scheduled ones. Cancelled
 * flights are left out, and a diverted flight ends where it actually landed.
 */
function parseFlighty(rows: string[][]): ImportedFlightLog[] {
  const header = rows[0]!.map((cell) => norm(cell));
  const col = (name: string) => header.indexOf(norm(name));
  const at = (row: readonly string[], ...names: string[]) => {
    for (const name of names) {
      const parsed = parseDate(row[col(name)]);
      if (parsed?.localTime) return parsed;
    }
    return null;
  };
  const flights: ImportedFlightLog[] = [];
  for (const row of rows.slice(1)) {
    if (/^true$/i.test(row[col('canceled')]?.trim() ?? '')) continue;
    const date = parseDate(row[col('date')]);
    const from = airportCode(row[col('from')]);
    const to = airportCode(clean(row[col('diverted to')]) ?? row[col('to')]);
    if (!date || !from || !to) continue;
    const departure = at(row, 'gate departure actual', 'take off actual', 'gate departure scheduled', 'take off scheduled');
    const arrival = at(row, 'gate arrival actual', 'landing actual', 'gate arrival scheduled', 'landing scheduled');
    const airline = clean(row[col('airline')])?.toUpperCase() ?? null;
    const number = clean(row[col('flight')])?.toUpperCase().replace(/^0+(?=\d)/, '') ?? null;
    const carrier = airline && /^[A-Z0-9]{2,3}$/.test(airline) ? airline : null;
    flights.push({
      source: 'flighty',
      departureDate: date.date,
      departureAt: null,
      departureLocalTime: departure?.localTime ?? null,
      arrivalDateLocal: arrival?.date ?? null,
      arrivalLocalTime: arrival?.localTime ?? null,
      from,
      to,
      airline: null,
      flightNumber: carrier && number && /^\d{1,5}[A-Z]?$/.test(number) ? `${carrier}${number}` : number,
      aircraftType: clean(row[col('aircraft type name')]),
      durationMinutes: null,
      seat: clean(row[col('seat')]),
    });
  }
  return flights;
}

const jsonObject = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
const jsonText = (value: unknown): string | null => typeof value === 'string' ? clean(value) : null;

/** One AirTrail flight. Its times are instants in UTC, and so is its date once a time is known. */
interface AirTrailRecord {
  text: (name: string) => string | null;
  from: { code: string; name: string | null };
  to: { code: string; name: string | null };
  airline: string | null;
  carrier: string | null;
  aircraft: string | null;
  seconds: number;
  seat: string | null;
}

function airTrailFlight(record: AirTrailRecord): ImportedFlightLog | null {
  const { text, from, to } = record;
  // A flight known only by its year or month has no day to go to in the logbook.
  if ((text('datePrecision') ?? 'day').toLowerCase() !== 'day') return null;
  const date = parseDate(text('date') ?? undefined);
  if (!date || (!from.code && !from.name) || (!to.code && !to.name)) return null;
  const instant = (...names: string[]) => {
    for (const name of names) {
      const at = parseDate(text(name) ?? undefined)?.at;
      if (typeof at === 'number') return at;
    }
    return null;
  };
  const minutes = (departure: number | null, arrival: number | null) =>
    departure !== null && arrival !== null && arrival > departure ? Math.round((arrival - departure) / 60_000) : null;
  const departureAt = instant('departure', 'takeoffActual', 'departureScheduled', 'takeoffScheduled');
  const durationMinutes = [
    minutes(instant('departure'), instant('arrival')),
    record.seconds > 0 ? Math.round(record.seconds / 60) : null,
    minutes(departureAt, instant('arrival', 'landingActual', 'arrivalScheduled', 'landingScheduled')),
  ].find((value) => value !== null && value > 0 && value <= MAX_FLIGHT_DURATION_MINUTES) ?? null;
  const rawNumber = text('flightNumber')?.toUpperCase().replace(/[\s-]/g, '') ?? null;
  const parsed = rawNumber === null ? null : parseFlightNumber(rawNumber) ?? parseFlightNumber(`${record.carrier ?? ''}${rawNumber}`);
  return {
    source: 'airtrail',
    departureDate: date.date,
    departureAt,
    departureLocalTime: null,
    arrivalDateLocal: null,
    arrivalLocalTime: null,
    from: from.code,
    to: to.code,
    departureAirportName: from.name,
    arrivalAirportName: to.name,
    airline: record.airline,
    flightNumber: parsed ? `${parsed.carrier}${parsed.number}` : rawNumber,
    aircraftType: record.aircraft,
    durationMinutes,
    seat: record.seat,
  };
}

const AIRTRAIL_REQUIRED = ['date', 'departure', 'arrival', 'duration', 'flightnumber', 'aircraftreg', 'from', 'to'];

/** AirTrail's CSV names the airports without their codes, and gives durations in seconds. */
function parseAirTrail(rows: string[][]): ImportedFlightLog[] {
  const header = rows[0]!.map((cell) => norm(cell));
  return rows.slice(1).flatMap((row) => {
    const text = (name: string) => clean(row[header.indexOf(name.toLowerCase())]);
    const airport = (name: string) => {
      const value = text(name);
      return value && /^[A-Z0-9]{3,4}$/.test(value) ? { code: value, name: null } : { code: '', name: value };
    };
    return airTrailFlight({
      text, from: airport('from'), to: airport('to'), airline: text('airline'), carrier: null,
      aircraft: text('aircraft'), seconds: Number(text('duration')), seat: text('seatNumber'),
    }) ?? [];
  });
}

/** AirTrail's JSON backup, where airports, airlines and aircraft are objects. */
function parseAirTrailJson(text: string): FlightLog {
  let file: Record<string, unknown> | null;
  try {
    file = jsonObject(JSON.parse(text));
  } catch {
    throw new FlightLogImportError('invalid JSON file');
  }
  const items = file?.flights;
  if (!Array.isArray(items) || !items.some((item) => jsonObject(jsonObject(item)?.from))) {
    throw new FlightLogImportError('unrecognized flight diary format');
  }
  if (items.length > MAX_IMPORTED_FLIGHTS) throw new FlightLogImportError(`more than ${MAX_IMPORTED_FLIGHTS} flights`);
  const flights = items.flatMap((item) => {
    const flight = jsonObject(item) ?? {};
    const airport = (value: unknown) => {
      const data = jsonObject(value);
      return { code: jsonText(data?.icao) ?? jsonText(data?.iata) ?? jsonText(data?.code) ?? '', name: jsonText(data?.name) };
    };
    const airline = jsonObject(flight.airline);
    // Before version 3 the passengers were called seats. With several of them, nothing says which one is the person importing.
    const passengers = [flight.passengers, flight.seats].find(Array.isArray) ?? [];
    return airTrailFlight({
      text: (name) => jsonText(flight[name]),
      from: airport(flight.from),
      to: airport(flight.to),
      airline: jsonText(airline?.name),
      carrier: jsonText(airline?.iata) ?? jsonText(airline?.icao),
      aircraft: jsonText(jsonObject(flight.aircraft)?.name),
      seconds: Number(flight.duration),
      seat: passengers.length === 1 ? jsonText(jsonObject(passengers[0])?.seatNumber) : null,
    }) ?? [];
  });
  return { flights, unread: items.length - flights.length };
}

/** Recognises the same flight of the same file later, on a phone or on an instance. Changing it brings duplicates. */
export function importedFlightKey(flight: ImportedFlightLog, departureIdent: string, arrivalIdent: string): string {
  return [flight.source, flight.departureDate, departureIdent, arrivalIdent, flight.flightNumber ?? '', flight.seat ?? ''].join('|').toUpperCase();
}

export interface FlightLog {
  flights: ImportedFlightLog[];
  /** Lines left out: cancelled, or without a day or an airport. */
  unread: number;
}

/** Import Flighty, AirTrail (CSV or JSON), OpenFlights, myFlightradar24, or App in the Air flight logs. */
export function parseFlightLog(text: string): ImportedFlightLog[] {
  return readFlightLog(text).flights;
}

export function readFlightLog(text: string): FlightLog {
  assertImportTextSize(text);
  if (/^\uFEFF?\s*[{[]/.test(text)) return parseAirTrailJson(text.replace(/^\uFEFF/, ''));
  assertRawLineLimit(text);
  const firstLine = firstNonEmptyLineRange(text);
  if (!firstLine) throw new FlightLogImportError('empty flight log');
  const delimiter = chooseDelimiter(text, firstLine[0], firstLine[1]);
  const cleanText = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const rows = parseRows(cleanText, delimiter, MAX_IMPORTED_FLIGHTS + 1);
  if (rows.length - 1 > MAX_IMPORTED_FLIGHTS) {
    throw new FlightLogImportError(`more than ${MAX_IMPORTED_FLIGHTS} flights`);
  }
  const header = rows[0]!.map((cell) => norm(cell));
  const counted = (flights: ImportedFlightLog[]): FlightLog => ({ flights, unread: rows.length - 1 - flights.length });
  if (FLIGHTY_REQUIRED.every((name) => header.includes(norm(name)))) return counted(parseFlighty(rows));
  if (AIRTRAIL_REQUIRED.every((name) => header.includes(name))) return counted(parseAirTrail(rows));
  if (header[0] === 'date' && header[1] === 'from' && header[2] === 'to') return counted(parseHeaderFile(rows, 'openflights'));
  if (field(header, ['flight number', 'flight_number', 'flight code']) >= 0 && field(header, ['origin', 'from', 'departure airport']) >= 0) {
    return counted(parseHeaderFile(rows, 'flightradar24'));
  }
  if (header.includes('flight number') && header.includes('from') && header.includes('to')) return counted(parseHeaderFile(rows, 'flightradar24'));

  // App in the Air's emailed data.txt was a semicolon separated export. Third-party parsers
  // document flight fields at positions 7–15; accept only plausible rows so section metadata is skipped.
  const appFlights: ImportedFlightLog[] = [];
  for (const row of rows) {
    if (row.length < 16) continue;
    const from = airportCode(row[10]);
    const to = airportCode(row[11]);
    const when = parseDate(row[12]);
    const arrived = parseDate(row[13]);
    if (!from || !to || !when) continue;
    const elapsed = when.at !== null && arrived && arrived.at !== null ? Math.round((arrived.at - when.at) / 60_000) : null;
    appFlights.push({
      source: 'app-in-the-air',
      departureDate: when.date,
      departureAt: when.at,
      departureLocalTime: when.localTime,
      arrivalDateLocal: arrived?.date ?? (parseDate(row[15])?.date ?? null),
      arrivalLocalTime: parseDate(row[15])?.localTime ?? null,
      from,
      to,
      airline: clean(row[7]),
      flightNumber: clean(row[8]),
      aircraftType: clean(row[9]),
      durationMinutes: elapsed !== null && elapsed > 0 ? elapsed : null,
      seat: clean(row[1]),
    });
  }
  // The other lines of that file are not flights.
  if (appFlights.length) return { flights: appFlights, unread: 0 };

  if (header.includes('date') && header.includes('from') && header.includes('to')) return counted(parseHeaderFile(rows, 'openflights'));
  throw new FlightLogImportError('unrecognized flight diary format');
}
