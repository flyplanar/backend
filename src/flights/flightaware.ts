/**
 * Flight status of the day with the instance's FlightAware AeroAPI key. The administrator must use
 * a license that permits sharing with connected users; the Personal license is for one individual.
 * Built from the AeroAPI v4 OpenAPI spec: GET /flights/{ident}, header
 * x-apikey, times in ISO UTC, delays in seconds. The query window is limited to 10 days back and
 * 2 days ahead; further out, GET /schedules gives the published times up to a year ahead.
 */
import { isPlace, type AircraftPosition } from './aircraft-position.ts';
import { ProviderError, type FlightStatus, type FlightStatusReport, type ProviderEndpoint, type StatusFetch } from './aerodatabox.ts';
import type { RouteFlight } from './route-search.ts';

export const FLIGHTAWARE_BASE = 'https://aeroapi.flightaware.com/aeroapi';

const DAY = 24 * 3600_000;
/** Margins inside the documented window, so clock skew does not turn into a 400. */
const PAST_LIMIT_MS = 10 * DAY - 3600_000;
const FUTURE_LIMIT_MS = 2 * DAY - 3600_000;
/** GET /schedules answers up to one year ahead, end of the range included. */
const TIMETABLE_LIMIT_MS = 363 * DAY;

interface RawAirport {
  code?: string | null;
  code_icao?: string | null;
  code_iata?: string | null;
  name?: string | null;
  timezone?: string | null;
}
interface RawFlight {
  fa_flight_id?: string | null;
  inbound_fa_flight_id?: string | null;
  ident?: string;
  ident_iata?: string | null;
  operator_iata?: string | null;
  operator_icao?: string | null;
  registration?: string | null;
  aircraft_type?: string | null;
  origin?: RawAirport | null;
  destination?: RawAirport | null;
  scheduled_out?: string | null;
  estimated_out?: string | null;
  actual_out?: string | null;
  scheduled_off?: string | null;
  estimated_off?: string | null;
  actual_off?: string | null;
  scheduled_on?: string | null;
  estimated_on?: string | null;
  actual_on?: string | null;
  scheduled_in?: string | null;
  estimated_in?: string | null;
  actual_in?: string | null;
  gate_origin?: string | null;
  gate_destination?: string | null;
  terminal_origin?: string | null;
  terminal_destination?: string | null;
  baggage_claim?: string | null;
  departure_delay?: number | null;
  arrival_delay?: number | null;
  status?: string | null;
  cancelled?: boolean;
  diverted?: boolean;
}

const blank = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);
const iso = (s: string | null | undefined) => {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};
const stamp = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** "YYYY-MM-DD" and "HH:MM" of an instant in an IANA time zone; UTC when the zone is unknown. */
export function wallClock(isoTime: string, timeZone: string | null | undefined): { date: string; time: string } | null {
  const t = Date.parse(isoTime);
  if (!Number.isFinite(t)) return null;
  const parts = (zone: string) => {
    const f = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    return Object.fromEntries(f.formatToParts(new Date(t)).map((p) => [p.type, p.value]));
  };
  let p: Record<string, string>;
  try {
    p = parts(timeZone || 'UTC');
  } catch {
    p = parts('UTC');
  }
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

/** Query window around the local departure date, clamped to what AeroAPI accepts; null if none. */
export function flightAwareWindow(date: string, now: number): { start: string; end: string } | null {
  const day = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(day)) return null;
  // Local dates run from UTC−12 to UTC+14: one day before, two after cover every zone.
  const start = Math.max(day - DAY, now - PAST_LIMIT_MS);
  const end = Math.min(day + 2 * DAY, now + FUTURE_LIMIT_MS);
  return start < end ? { start: stamp(start), end: stamp(end) } : null;
}

export function flightAwareRequest(key: string, flightNumber: string, window: { start: string; end: string }): { url: string; headers: Record<string, string> } {
  const ident = flightNumber.replace(/\s+/g, '').toUpperCase();
  const q = `ident_type=designator&start=${encodeURIComponent(window.start)}&end=${encodeURIComponent(window.end)}`;
  return { url: `${FLIGHTAWARE_BASE}/flights/${encodeURIComponent(ident)}?${q}`, headers: { Accept: 'application/json', 'x-apikey': key.trim() } };
}

const matches = (a: RawAirport | null | undefined, code: string | null | undefined) => {
  if (!code) return true;
  const c = code.toUpperCase();
  return !!a && [a.code_iata, a.code_icao, a.code].some((x) => x?.toUpperCase() === c);
};

function statusOf(f: RawFlight): { status: FlightStatus; mayBeCancelled: boolean } {
  const text = f.status ?? '';
  if (f.diverted) return { status: 'diverted', mayBeCancelled: false };
  // A flight that moved is not cancelled, even if FlightAware stopped tracking it.
  if (f.actual_in) return { status: 'arrived', mayBeCancelled: false };
  if (f.actual_on) return { status: 'landed', mayBeCancelled: false };
  if (f.actual_off) return { status: 'airborne', mayBeCancelled: false };
  if (f.actual_out) return { status: 'departed', mayBeCancelled: false };
  // `cancelled` means "no longer tracked", not always a cancellation: trust it with the status text.
  if (f.cancelled) return /cancel/i.test(text) ? { status: 'cancelled', mayBeCancelled: false } : { status: 'unknown', mayBeCancelled: true };
  if ((f.departure_delay ?? 0) >= 15 * 60 || /delay/i.test(text)) return { status: 'delayed', mayBeCancelled: false };
  if (f.estimated_out || /on time/i.test(text)) return { status: 'on_time', mayBeCancelled: false };
  return { status: 'scheduled', mayBeCancelled: false };
}

function endpoint(
  a: RawAirport | null | undefined,
  gate: { scheduled?: string | null; estimated?: string | null; actual?: string | null },
  runway: { scheduled?: string | null; estimated?: string | null; actual?: string | null },
  extra: { terminal?: string | null; gate?: string | null; belt?: string | null },
): ProviderEndpoint {
  // Without gate times (some legs only have runway ones), the runway times stand in for them,
  // so the card shows the estimate and the widget still knows when the flight leaves.
  const g = gate.scheduled ? gate : runway;
  const scheduled = iso(g.scheduled);
  const best = iso(g.actual) ?? iso(g.estimated);
  return {
    airport: blank(a?.code_icao) ?? blank(a?.code) ?? '',
    iata: blank(a?.code_iata),
    name: blank(a?.name),
    terminal: blank(extra.terminal),
    gate: blank(extra.gate),
    checkInDesk: null,
    baggageBelt: blank(extra.belt),
    gateTime: { scheduled, estimated: iso(g.estimated), actual: iso(g.actual) },
    runwayTime: { scheduled: iso(runway.scheduled), estimated: iso(runway.estimated), actual: iso(runway.actual) },
    scheduledLocal: scheduled ? (wallClock(scheduled, a?.timezone)?.time ?? null) : null,
    estimatedLocal: best ? (wallClock(best, a?.timezone)?.time ?? null) : null,
  };
}

/** The leg of the response flying that route on that local departure date; null when none does. */
export function parseFlightAware(
  body: unknown,
  match: { date: string; from?: string | null; to?: string | null },
  fetchedAt = Date.now(),
): FlightStatusReport | null {
  const flights = (body as { flights?: unknown } | null)?.flights;
  if (!Array.isArray(flights)) throw new ProviderError('format', 'unexpected FlightAware response');
  const f = (flights as RawFlight[]).find((x) => {
    if (!x || !matches(x.origin, match.from) || !matches(x.destination, match.to)) return false;
    const out = x.scheduled_out ?? x.scheduled_off;
    return !!out && wallClock(out, x.origin?.timezone)?.date === match.date;
  });
  return f ? flightAwareReport(f, fetchedAt) : null;
}

function flightAwareReport(f: RawFlight, fetchedAt: number): FlightStatusReport {
  const { status, mayBeCancelled } = statusOf(f);
  const departure = endpoint(
    f.origin,
    { scheduled: f.scheduled_out, estimated: f.estimated_out, actual: f.actual_out },
    { scheduled: f.scheduled_off, estimated: f.estimated_off, actual: f.actual_off },
    { terminal: f.terminal_origin, gate: f.gate_origin },
  );
  const arrival = endpoint(
    f.destination,
    { scheduled: f.scheduled_in, estimated: f.estimated_in, actual: f.actual_in },
    { scheduled: f.scheduled_on, estimated: f.estimated_on, actual: f.actual_on },
    { terminal: f.terminal_destination, gate: f.gate_destination, belt: f.baggage_claim },
  );
  const minutes = (s: number | null | undefined) => (typeof s === 'number' && Number.isFinite(s) ? Math.round(s / 60) : null);
  return {
    provider: 'flightaware',
    number: blank(f.ident_iata) ?? blank(f.ident) ?? '',
    carrierIata: blank(f.operator_iata),
    carrierIcao: blank(f.operator_icao),
    airline: null,
    status,
    rawStatus: f.status ?? '',
    departure,
    arrival,
    aircraft: f.registration || f.aircraft_type ? { registration: blank(f.registration), modelName: blank(f.aircraft_type) } : null,
    refs: { flight: blank(f.fa_flight_id), inbound: blank(f.inbound_fa_flight_id) },
    delayMinutes: minutes(f.departure_delay),
    arrivalDelayMinutes: minutes(f.arrival_delay),
    mayBeCancelled,
    updatedAt: new Date(fetchedAt).toISOString(),
    fetchedAt,
  };
}

function assertOk(status: number): void {
  if (status === 401 || status === 403) throw new ProviderError('auth', `FlightAware rejected the key (HTTP ${status})`);
  // Its plans limit result sets per minute (10 on Personal), not requests per month.
  if (status === 429) throw new ProviderError('quota', 'FlightAware rate limit reached (HTTP 429)', true);
  if (status < 200 || status >= 300) throw new ProviderError('http', `FlightAware HTTP ${status}`);
}

interface RawScheduled {
  ident?: string;
  ident_icao?: string | null;
  ident_iata?: string | null;
  actual_ident?: string | null;
  actual_ident_icao?: string | null;
  actual_ident_iata?: string | null;
  aircraft_type?: string | null;
  scheduled_out?: string | null;
  scheduled_in?: string | null;
  origin?: string | null;
  origin_icao?: string | null;
  origin_iata?: string | null;
  destination?: string | null;
  destination_icao?: string | null;
  destination_iata?: string | null;
}

/** Whether some departures of that local date are further ahead than GET /flights answers. */
export function needsTimetable(date: string, now: number): boolean {
  const day = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(day) && day + 1.5 * DAY > now + FUTURE_LIMIT_MS && day < now + TIMETABLE_LIMIT_MS;
}

/** Published timetable of a flight number on a route: GET /schedules/{start}/{end}. */
export function flightAwareTimetableRequest(key: string, flightNumber: string, date: string, from: string, to: string): { url: string; headers: Record<string, string> } | null {
  const digits = /^(?:[A-Z]{3}|[A-Z0-9]{2})(\d{1,4})[A-Z]?$/.exec(flightNumber.replace(/\s+/g, '').toUpperCase())?.[1];
  const day = Date.parse(`${date}T00:00:00Z`);
  if (!digits || !Number.isFinite(day)) return null;
  // Every UTC time that can fall on that local date, from UTC+14 to UTC−12.
  const range = `${encodeURIComponent(stamp(day - 14 * 3600_000))}/${encodeURIComponent(stamp(day + 1.5 * DAY))}`;
  // No airline filter: one IATA code can cover several operators (U2 is EZY, EJU and EZS).
  const q = `origin=${encodeURIComponent(from)}&destination=${encodeURIComponent(to)}&flight_number=${Number(digits)}`;
  return { url: `${FLIGHTAWARE_BASE}/schedules/${range}?${q}`, headers: { Accept: 'application/json', 'x-apikey': key.trim() } };
}

/** Time zones never change for an airport, and each lookup is billed: kept while the process runs. */
const airportZones = new Map<string, string>();

async function airportZone(code: string, headers: Record<string, string>, get: StatusFetch): Promise<string | null> {
  const known = airportZones.get(code);
  if (known) return known;
  const res = await get(`${FLIGHTAWARE_BASE}/airports/${encodeURIComponent(code)}`, { headers });
  if (res.status === 404) return null;
  assertOk(res.status);
  const zone = blank(((await res.json()) as { timezone?: string | null } | null)?.timezone);
  if (zone) airportZones.set(code, zone);
  return zone;
}

/** Scheduled times only: status, gates and delays come from GET /flights nearer to departure. */
async function fetchTimetable(
  options: { key: string; flightNumber: string; date: string; from?: string | null; to?: string | null },
  now: number,
  get: StatusFetch,
): Promise<FlightStatusReport | null> {
  if (!options.from || !options.to) return null;
  const request = flightAwareTimetableRequest(options.key, options.flightNumber, options.date, options.from, options.to);
  if (!request) return null;
  const res = await get(request.url, { headers: request.headers });
  if (res.status === 404) return null;
  assertOk(res.status);
  const scheduled = ((await res.json()) as { scheduled?: unknown } | null)?.scheduled;
  if (!Array.isArray(scheduled)) throw new ProviderError('format', 'unexpected FlightAware response');
  const legs = (scheduled as RawScheduled[]).filter((x) => !!iso(x?.scheduled_out));
  if (!legs.length) return null;

  const originCode = blank(legs[0]!.origin_icao) ?? options.from;
  const originZone = await airportZone(originCode, request.headers, get);
  const sameDay = legs.filter((x) => wallClock(x.scheduled_out!, originZone)?.date === options.date);
  const wanted = options.flightNumber.replace(/\s+/g, '').toUpperCase();
  const exact = sameDay.find((x) => [x.ident_iata, x.ident_icao, x.ident, x.actual_ident_iata, x.actual_ident_icao, x.actual_ident].some((i) => i?.toUpperCase() === wanted));
  // Listed under another code of the same airline: accepted when it is the only departure.
  const single = new Set(sameDay.map((x) => iso(x.scheduled_out))).size === 1 ? sameDay[0] : undefined;
  const leg = exact ?? single;
  if (!leg) return null;

  const destinationZone = await airportZone(blank(leg.destination_icao) ?? options.to, request.headers, get);
  const side = (codes: { code?: string | null; icao?: string | null; iata?: string | null }, at: string | null | undefined, zone: string | null) => {
    const times = { scheduled: at };
    const e = endpoint({ code: codes.code, code_icao: codes.icao, code_iata: codes.iata, timezone: zone }, times, {}, {});
    // Without a zone the UTC time would pass for a local one.
    return zone ? e : { ...e, scheduledLocal: null };
  };
  return {
    provider: 'flightaware',
    number: wanted,
    carrierIata: null,
    carrierIcao: null,
    airline: null,
    status: 'scheduled',
    rawStatus: 'Scheduled',
    departure: side({ code: leg.origin, icao: leg.origin_icao, iata: leg.origin_iata }, leg.scheduled_out, originZone),
    arrival: side({ code: leg.destination, icao: leg.destination_icao, iata: leg.destination_iata }, leg.scheduled_in, destinationZone),
    aircraft: blank(leg.aircraft_type) ? { registration: null, modelName: blank(leg.aircraft_type) } : null,
    delayMinutes: null,
    arrivalDelayMinutes: null,
    mayBeCancelled: false,
    updatedAt: new Date(now).toISOString(),
    fetchedAt: now,
    timetable: true,
  };
}

/** Fetch and parse; null when FlightAware knows no such leg or the date is outside what it covers. */
export async function fetchFlightAwareStatus(
  options: { key: string; flightNumber: string; date: string; from?: string | null; to?: string | null; now?: number },
  get: StatusFetch,
): Promise<FlightStatusReport | null> {
  const now = options.now ?? Date.now();
  const window = flightAwareWindow(options.date, now);
  const report = window ? await fetchLeg(options, window, now, get) : null;
  return report ?? (needsTimetable(options.date, now) ? fetchTimetable(options, now, get) : null);
}

async function fetchLeg(
  options: { key: string; flightNumber: string; date: string; from?: string | null; to?: string | null },
  window: { start: string; end: string },
  now: number,
  get: StatusFetch,
): Promise<FlightStatusReport | null> {
  const { url, headers } = flightAwareRequest(options.key, options.flightNumber, window);
  const res = await get(url, { headers });
  if (res.status === 404) return null;
  assertOk(res.status);
  return parseFlightAware(await res.json(), { date: options.date, from: options.from, to: options.to }, now);
}

const keyed = (key: string) => ({ Accept: 'application/json', 'x-apikey': key.trim() });

/**
 * A finished flight older than GET /flights covers: GET /history/flights, back to 2011. Not part of
 * the Personal tier, whose keys are answered 401 or 403.
 */
export async function fetchFlightAwareHistory(
  options: { key: string; flightNumber: string; date: string; from?: string | null; to?: string | null; now?: number },
  get: StatusFetch,
): Promise<FlightStatusReport | null> {
  const now = options.now ?? Date.now();
  const day = Date.parse(`${options.date}T00:00:00Z`);
  if (!Number.isFinite(day) || day < Date.UTC(2011, 0, 2)) return null;
  const ident = options.flightNumber.replace(/\s+/g, '').toUpperCase();
  const end = Math.min(day + 2 * DAY, now - 60_000);
  const range = `start=${encodeURIComponent(stamp(day - DAY))}&end=${encodeURIComponent(stamp(end))}`;
  const res = await get(`${FLIGHTAWARE_BASE}/history/flights/${encodeURIComponent(ident)}?ident_type=designator&${range}`, { headers: keyed(options.key) });
  if (res.status === 404) return null;
  assertOk(res.status);
  return parseFlightAware(await res.json(), { date: options.date, from: options.from, to: options.to }, now);
}

/** A flight by FlightAware's own id, such as the previous one of an aircraft (`refs.inbound`). */
export async function fetchFlightAwareById(key: string, id: string, get: StatusFetch, now = Date.now()): Promise<FlightStatusReport | null> {
  const res = await get(`${FLIGHTAWARE_BASE}/flights/${encodeURIComponent(id)}?ident_type=fa_flight_id`, { headers: keyed(key) });
  if (res.status === 404) return null;
  assertOk(res.status);
  const flight = ((await res.json()) as { flights?: RawFlight[] } | null)?.flights?.[0];
  return flight ? flightAwareReport(flight, now) : null;
}

interface RawPosition {
  latitude?: number;
  longitude?: number;
  altitude?: number | null;
  groundspeed?: number | null;
  heading?: number | null;
  timestamp?: string;
}

function positionOf(p: RawPosition | null | undefined): AircraftPosition | null {
  const at = Date.parse(p?.timestamp ?? '');
  if (!p || !Number.isFinite(at) || !isPlace(p.latitude, p.longitude)) return null;
  return {
    t: at,
    lat: p.latitude!,
    lon: p.longitude!,
    // Hundreds of feet.
    altitudeFt: typeof p.altitude === 'number' ? p.altitude * 100 : null,
    groundSpeedKt: typeof p.groundspeed === 'number' ? p.groundspeed : null,
    trackDeg: typeof p.heading === 'number' ? p.heading : null,
  };
}

/** Latest position of a flight, by FlightAware's id. */
export async function fetchFlightAwarePosition(key: string, id: string, get: StatusFetch): Promise<AircraftPosition | null> {
  const res = await get(`${FLIGHTAWARE_BASE}/flights/${encodeURIComponent(id)}/position`, { headers: keyed(key) });
  if (res.status === 404) return null;
  assertOk(res.status);
  return positionOf(((await res.json()) as { last_position?: RawPosition } | null)?.last_position);
}

/** The path a flight flew, by FlightAware's id. `history` reaches past ten days, on the paid tiers. */
export async function fetchFlightAwareTrack(key: string, id: string, history: boolean, get: StatusFetch): Promise<AircraftPosition[]> {
  const res = await get(`${FLIGHTAWARE_BASE}${history ? '/history' : ''}/flights/${encodeURIComponent(id)}/track`, { headers: keyed(key) });
  if (res.status === 404) return [];
  assertOk(res.status);
  const positions = ((await res.json()) as { positions?: RawPosition[] } | null)?.positions;
  return Array.isArray(positions) ? positions.flatMap((p) => positionOf(p) ?? []) : [];
}

/** Every published departure of a route on a local date, up to a year ahead: GET /schedules without a number. */
export async function fetchFlightAwareRoute(
  options: { key: string; from: string; to: string; date: string; now: number },
  get: StatusFetch,
): Promise<RouteFlight[]> {
  const day = Date.parse(`${options.date}T00:00:00Z`);
  if (!Number.isFinite(day) || day > options.now + TIMETABLE_LIMIT_MS) return [];
  const headers = keyed(options.key);
  const range = `${encodeURIComponent(stamp(day - 14 * 3600_000))}/${encodeURIComponent(stamp(day + 1.5 * DAY))}`;
  // Codeshares are left out: the same aircraft would be listed under every partner's number.
  const q = `origin=${encodeURIComponent(options.from)}&destination=${encodeURIComponent(options.to)}&include_codeshares=false&max_pages=3`;
  const res = await get(`${FLIGHTAWARE_BASE}/schedules/${range}?${q}`, { headers });
  if (res.status === 404) return [];
  assertOk(res.status);
  const scheduled = ((await res.json()) as { scheduled?: RawScheduled[] } | null)?.scheduled;
  if (!Array.isArray(scheduled)) throw new ProviderError('format', 'unexpected FlightAware response');
  const first = scheduled.find((x) => iso(x?.scheduled_out));
  if (!first) return [];
  // The timetable is in UTC: which departures are on that date depends on the airport's zone.
  const zone = await airportZone(blank(first.origin_icao) ?? options.from, headers, get);
  return scheduled.flatMap((x): RouteFlight[] => {
    const departure = iso(x?.scheduled_out);
    const arrival = iso(x?.scheduled_in);
    const number = blank(x?.ident_iata) ?? blank(x?.ident_icao) ?? blank(x?.ident);
    if (!number || !departure || wallClock(departure, zone)?.date !== options.date) return [];
    return [{
      number, airline: null, departureAt: Date.parse(departure), arrivalAt: arrival ? Date.parse(arrival) : null,
      departureLocal: null, arrivalLocal: null, aircraft: blank(x.aircraft_type),
    }];
  });
}
