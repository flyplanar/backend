/**
 * Flight status from AeroDataBox, normalised to the report the Planar app understands. The app has
 * its own copy of this parser for people who use a key without an instance: keep the report shape
 * in sync. Content requires attribution with a link to AeroDataBox and may be cached 7 days at most.
 */
export type FlightStatus =
  | 'scheduled' | 'on_time' | 'delayed' | 'boarding' | 'departed' | 'airborne'
  | 'landed' | 'arrived' | 'cancelled' | 'diverted' | 'unknown';

export type StatusProviderId = 'aerodatabox' | 'flightaware' | 'airlabs';

export interface TimeTriple {
  scheduled: string | null;
  estimated: string | null;
  actual: string | null;
}

export interface FlightEndpoint {
  airport: string;
  terminal: string | null;
  gate: string | null;
  checkInDesk: string | null;
  baggageBelt: string | null;
  gateTime: TimeTriple;
  runwayTime: TimeTriple;
}

export type AeroDataBoxGateway = 'rapidapi' | 'apimarket' | 'direct';
export const AERODATABOX_GATEWAYS: readonly AeroDataBoxGateway[] = ['rapidapi', 'apimarket', 'direct'];
export const AERODATABOX_URL = 'https://aerodatabox.com';

export const AERODATABOX_GATEWAY_CONFIG: Record<AeroDataBoxGateway, { base: string; headers: (key: string) => Record<string, string> }> = {
  rapidapi: {
    base: 'https://aerodatabox.p.rapidapi.com',
    headers: (key) => ({ 'X-RapidAPI-Key': key, 'X-RapidAPI-Host': 'aerodatabox.p.rapidapi.com' }),
  },
  apimarket: { base: 'https://prod.api.market/api/v1/aedbx/aerodatabox', headers: (key) => ({ 'x-api-market-key': key }) },
  direct: { base: 'https://api.aerodatabox.com', headers: (key) => ({ 'X-Api-Key': key }) },
};

export interface ProviderEndpoint extends FlightEndpoint {
  iata: string | null;
  name: string | null;
  /** Wall-clock time at the airport ("HH:MM"), scheduled and best estimate. */
  scheduledLocal: string | null;
  estimatedLocal: string | null;
}

export interface FlightStatusReport {
  provider: StatusProviderId;
  number: string;
  carrierIata: string | null;
  carrierIcao: string | null;
  airline: string | null;
  status: FlightStatus;
  /** Provider's own status word, kept for display and debugging. */
  rawStatus: string;
  departure: ProviderEndpoint;
  arrival: ProviderEndpoint;
  /** `icao24` lets the app read the path the aircraft flew from public ADS-B. */
  aircraft: { registration: string | null; modelName: string | null; icao24?: string | null } | null;
  /** The provider's own ids of this flight and of the one its aircraft flies before it. */
  refs?: { flight: string | null; inbound: string | null };
  /** Departure delay from the best estimate (minutes, negative = early), or null. */
  delayMinutes: number | null;
  /** Arrival delay from the best estimate (minutes, negative = early), or null. */
  arrivalDelayMinutes: number | null;
  /** The provider says the flight may be cancelled, without confirming it. */
  mayBeCancelled: boolean;
  /** Published times only: no live status, gate or delay was known yet. */
  timetable?: boolean;
  /** When the provider last updated this flight (ISO), and when we fetched it (ms). */
  updatedAt: string;
  fetchedAt: number;
}

export class ProviderError extends Error {
  override name = 'ProviderError';
  readonly kind: 'auth' | 'quota' | 'http' | 'format';
  /** A quota that refills within a minute or so, unlike a daily or monthly allowance. */
  readonly brief: boolean;
  constructor(kind: ProviderError['kind'], message: string, brief = false) {
    super(message);
    this.kind = kind;
    this.brief = brief;
  }
}

export function aeroDataBoxRequest(
  gateway: AeroDataBoxGateway,
  key: string,
  flightNumber: string,
  date: string,
): { url: string; headers: Record<string, string> } {
  const g = AERODATABOX_GATEWAY_CONFIG[gateway];
  const number = flightNumber.replace(/\s+/g, '').toUpperCase();
  return {
    url: `${g.base}/flights/number/${encodeURIComponent(number)}/${date}?withAircraftImage=false&withLocation=false&dateLocalRole=Departure`,
    headers: { Accept: 'application/json', ...g.headers(key.trim()) },
  };
}

const STATUS: Record<string, FlightStatus> = {
  Unknown: 'unknown',
  Expected: 'scheduled',
  CheckIn: 'on_time',
  Boarding: 'boarding',
  GateClosed: 'boarding',
  Departed: 'departed',
  EnRoute: 'airborne',
  Approaching: 'airborne',
  Delayed: 'delayed',
  Arrived: 'arrived',
  Canceled: 'cancelled',
  // "Uncertain, may be cancelled": not a firm cancellation (see mayBeCancelled).
  CanceledUncertain: 'unknown',
  Diverted: 'diverted',
};

interface RawTime {
  utc?: string;
  local?: string;
}
interface RawMovement {
  airport?: { icao?: string | null; iata?: string | null; name?: string };
  scheduledTime?: RawTime;
  revisedTime?: RawTime;
  predictedTime?: RawTime;
  runwayTime?: RawTime;
  terminal?: string | null;
  checkInDesk?: string | null;
  gate?: string | null;
  baggageBelt?: string | null;
}
interface RawLocation {
  lat?: number;
  lon?: number;
  altitude?: { feet?: number };
  groundSpeed?: { kt?: number };
  trueTrack?: { deg?: number };
  reportedAtUtc?: string;
}

export interface RawAeroDataBoxFlight {
  number?: string;
  status?: string;
  lastUpdatedUtc?: string;
  codeshareStatus?: string;
  departure?: RawMovement;
  arrival?: RawMovement;
  airline?: { name?: string; iata?: string | null; icao?: string | null };
  aircraft?: { reg?: string | null; modeS?: string | null; model?: string | null };
  location?: RawLocation | null;
}

/** AeroDataBox dates look like "2026-12-20 09:30Z" or "2026-12-20 10:30+01:00": normalise to ISO. */
export function normaliseTime(s: string | undefined | null): string | null {
  if (!s) return null;
  const iso = s.trim().replace(' ', 'T');
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

const clock = (local: string | undefined | null) => (local ? (/[T ](\d{2}:\d{2})/.exec(local)?.[1] ?? null) : null);
const blank = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);

const DEPARTED = new Set<FlightStatus>(['departed', 'airborne', 'landed', 'arrived', 'diverted']);

function endpoint(m: RawMovement | undefined, arrived: boolean): ProviderEndpoint {
  const scheduled = normaliseTime(m?.scheduledTime?.utc);
  const estimatedRaw = m?.revisedTime ?? m?.predictedTime;
  const estimated = normaliseTime(estimatedRaw?.utc);
  const runway = normaliseTime(m?.runwayTime?.utc);
  return {
    airport: blank(m?.airport?.icao) ?? '',
    iata: blank(m?.airport?.iata),
    name: blank(m?.airport?.name),
    terminal: blank(m?.terminal),
    gate: blank(m?.gate),
    checkInDesk: blank(m?.checkInDesk),
    baggageBelt: blank(m?.baggageBelt),
    // Once the movement happened, the revised time is the actual one; a predicted time never is.
    gateTime: { scheduled, estimated, actual: arrived ? normaliseTime(m?.revisedTime?.utc) : null },
    runwayTime: { scheduled: null, estimated: null, actual: runway },
    scheduledLocal: clock(m?.scheduledTime?.local),
    estimatedLocal: clock(estimatedRaw?.local),
  };
}

const sameAirport = (m: RawMovement | undefined, code: string | null | undefined) =>
  !code || (!!m?.airport && (m.airport.iata?.toUpperCase() === code.toUpperCase() || m.airport.icao?.toUpperCase() === code.toUpperCase()));

/**
 * The flight of the response matching the expected route (a number can fly several legs a day),
 * preferring the operating carrier's record over codeshares; null when none matches.
 */
export function parseAeroDataBox(body: unknown, match: { from?: string | null; to?: string | null } = {}, fetchedAt = Date.now()): FlightStatusReport | null {
  if (!Array.isArray(body)) throw new ProviderError('format', 'unexpected AeroDataBox response');
  const flights = (body as RawAeroDataBoxFlight[])
    .filter((f) => f && sameAirport(f.departure, match.from) && sameAirport(f.arrival, match.to))
    .sort((a, b) => Number(b.codeshareStatus === 'IsOperator') - Number(a.codeshareStatus === 'IsOperator'));
  return flights[0] ? aeroDataBoxReport(flights[0], fetchedAt) : null;
}

export function aeroDataBoxReport(f: RawAeroDataBoxFlight, fetchedAt: number): FlightStatusReport {
  const status = STATUS[f.status ?? 'Unknown'] ?? 'unknown';
  const departure = endpoint(f.departure, DEPARTED.has(status));
  const arrival = endpoint(f.arrival, status === 'arrived');
  const delay = (e: ProviderEndpoint) =>
    e.gateTime.scheduled && e.gateTime.estimated ? Math.round((Date.parse(e.gateTime.estimated) - Date.parse(e.gateTime.scheduled)) / 60_000) : null;
  return {
    provider: 'aerodatabox',
    number: (f.number ?? '').replace(/\s+/g, ' ').trim(),
    carrierIata: blank(f.airline?.iata),
    carrierIcao: blank(f.airline?.icao),
    airline: blank(f.airline?.name),
    status,
    rawStatus: f.status ?? 'Unknown',
    departure,
    arrival,
    aircraft: f.aircraft && (f.aircraft.reg || f.aircraft.model) ? { registration: blank(f.aircraft.reg), modelName: blank(f.aircraft.model), icao24: blank(f.aircraft.modeS)?.toLowerCase() ?? null } : null,
    delayMinutes: delay(departure),
    arrivalDelayMinutes: delay(arrival),
    mayBeCancelled: f.status === 'CanceledUncertain',
    updatedAt: normaliseTime(f.lastUpdatedUtc) ?? new Date(fetchedAt).toISOString(),
    fetchedAt,
  };
}

export type StatusFetch = (url: string, init: { headers: Record<string, string> }) => Promise<{ status: number; json(): Promise<unknown> }>;

export function assertAeroDataBoxOk(status: number): void {
  if (status === 401 || status === 403) throw new ProviderError('auth', `AeroDataBox rejected the key (HTTP ${status})`);
  if (status === 429) throw new ProviderError('quota', 'AeroDataBox quota or rate limit reached (HTTP 429)');
  if (status < 200 || status >= 300) throw new ProviderError('http', `AeroDataBox HTTP ${status}`);
}

/** Fetch and parse; null when the provider knows no such flight on that day. */
export async function fetchAeroDataBoxStatus(
  options: { gateway: AeroDataBoxGateway; key: string; flightNumber: string; date: string; from?: string | null; to?: string | null },
  get: StatusFetch,
): Promise<FlightStatusReport | null> {
  const { url, headers } = aeroDataBoxRequest(options.gateway, options.key, options.flightNumber, options.date);
  const res = await get(url, { headers });
  if (res.status === 204 || res.status === 404) return null;
  assertAeroDataBoxOk(res.status);
  return parseAeroDataBox(await res.json(), { from: options.from, to: options.to });
}
