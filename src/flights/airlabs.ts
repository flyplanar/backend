/**
 * Flight status with the instance's AirLabs key. Built from the Data API v9 docs:
 * GET /flight returns only the closest (live, scheduled or landed) flight of a number, with no
 * date parameter, so it only helps around the day of the flight. The key travels as the api_key
 * query parameter, as the API requires. The free plan only promises the scheduled local times: no
 * status, delay, gate or UTC time, so its flights cannot be watched. Errors come as {"error": {"code", "message"}}.
 */
import { ProviderError, type FlightStatus, type FlightStatusReport, type ProviderEndpoint, type StatusFetch } from './aerodatabox.ts';
import type { RouteFlight } from './route-search.ts';

export const AIRLABS_BASE = 'https://airlabs.co/api/v9';

interface RawAirLabs {
  flight_iata?: string | null;
  flight_icao?: string | null;
  airline_iata?: string | null;
  airline_icao?: string | null;
  reg_number?: string | null;
  aircraft_icao?: string | null;
  model?: string | null;
  dep_iata?: string | null;
  dep_icao?: string | null;
  dep_terminal?: string | null;
  dep_gate?: string | null;
  dep_time?: string | null;
  dep_time_utc?: string | null;
  dep_estimated?: string | null;
  dep_estimated_utc?: string | null;
  dep_actual?: string | null;
  dep_actual_utc?: string | null;
  arr_iata?: string | null;
  arr_icao?: string | null;
  arr_terminal?: string | null;
  arr_gate?: string | null;
  arr_baggage?: string | null;
  arr_time?: string | null;
  arr_time_utc?: string | null;
  arr_estimated?: string | null;
  arr_estimated_utc?: string | null;
  arr_actual?: string | null;
  arr_actual_utc?: string | null;
  dep_delayed?: number | null;
  arr_delayed?: number | null;
  status?: string | null;
  updated?: number | null;
}

const blank = (v: string | null | undefined) => (v && String(v).trim() ? String(v).trim() : null);
/** "2026-12-20 09:30" in UTC → ISO. */
const utc = (s: string | null | undefined) => {
  if (!s) return null;
  const t = Date.parse(`${s.trim().replace(' ', 'T')}Z`);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};
const clock = (local: string | null | undefined) => (local ? (/[T ](\d{2}:\d{2})/.exec(local)?.[1] ?? null) : null);

export function airLabsRequest(key: string, flightNumber: string): { url: string; headers: Record<string, string> } {
  const number = flightNumber.replace(/\s+/g, '').toUpperCase();
  // Three-letter prefix: ICAO designator (AFR6); otherwise IATA (AF6, U2 6806).
  const param = /^[A-Z]{3}\d/.test(number) ? 'flight_icao' : 'flight_iata';
  return {
    url: `${AIRLABS_BASE}/flight?${param}=${encodeURIComponent(number)}&api_key=${encodeURIComponent(key.trim())}`,
    headers: { Accept: 'application/json' },
  };
}

const STATUS: Record<string, FlightStatus> = {
  scheduled: 'scheduled',
  'en-route': 'airborne',
  active: 'airborne',
  landed: 'landed',
  cancelled: 'cancelled',
  diverted: 'diverted',
};

const ERRORS: Record<string, ProviderError['kind'] | null> = {
  unknown_api_key: 'auth',
  expired_api_key: 'auth',
  minute_limit_exceeded: 'quota',
  hour_limit_exceeded: 'quota',
  month_limit_exceeded: 'quota',
  not_found: null,
};

const same = (codes: (string | null | undefined)[], code: string | null | undefined) =>
  !code || codes.some((c) => c?.toUpperCase() === code.toUpperCase());

function endpoint(
  icao: string | null | undefined,
  iata: string | null | undefined,
  times: { local?: string | null; utc?: string | null; estLocal?: string | null; estUtc?: string | null; actLocal?: string | null; actUtc?: string | null },
  extra: { terminal?: string | null; gate?: string | null; belt?: string | null },
): ProviderEndpoint {
  return {
    airport: blank(icao) ?? blank(iata) ?? '',
    iata: blank(iata),
    name: null,
    terminal: blank(extra.terminal),
    gate: blank(extra.gate),
    checkInDesk: null,
    baggageBelt: blank(extra.belt),
    gateTime: { scheduled: utc(times.utc), estimated: utc(times.estUtc), actual: utc(times.actUtc) },
    runwayTime: { scheduled: null, estimated: null, actual: null },
    scheduledLocal: clock(times.local),
    estimatedLocal: clock(times.actLocal) ?? clock(times.estLocal),
  };
}

/** The flight of the response if it departs on that local date on that route; null otherwise. */
export function parseAirLabs(body: unknown, match: { date: string; from?: string | null; to?: string | null }, fetchedAt = Date.now()): FlightStatusReport | null {
  if (!body || typeof body !== 'object') throw new ProviderError('format', 'unexpected AirLabs response');
  const error = (body as { error?: { code?: string; message?: string } }).error;
  if (error) {
    const kind = ERRORS[error.code ?? ''];
    if (kind === null) return null;
    throw new ProviderError(kind ?? 'http', `AirLabs: ${error.code ?? error.message ?? 'error'}`, error.code === 'minute_limit_exceeded');
  }
  const f = (body as { response?: RawAirLabs | null }).response;
  if (!f || typeof f !== 'object' || Array.isArray(f)) return null;
  if (!same([f.dep_iata, f.dep_icao], match.from) || !same([f.arr_iata, f.arr_icao], match.to)) return null;
  // The closest flight may be yesterday's or tomorrow's: keep it only for the asked local date.
  if (!f.dep_time?.startsWith(match.date)) return null;
  const delay = (d: number | null | undefined) => (typeof d === 'number' && Number.isFinite(d) ? Math.round(d) : null);
  const delayMinutes = delay(f.dep_delayed);
  let status = STATUS[(f.status ?? '').toLowerCase()] ?? 'unknown';
  if (status === 'scheduled' && (delayMinutes ?? 0) >= 15) status = 'delayed';
  return {
    provider: 'airlabs',
    number: blank(f.flight_iata) ?? blank(f.flight_icao) ?? '',
    carrierIata: blank(f.airline_iata),
    carrierIcao: blank(f.airline_icao),
    airline: null,
    status,
    rawStatus: f.status ?? '',
    departure: endpoint(f.dep_icao, f.dep_iata, { local: f.dep_time, utc: f.dep_time_utc, estLocal: f.dep_estimated, estUtc: f.dep_estimated_utc, actLocal: f.dep_actual, actUtc: f.dep_actual_utc }, { terminal: f.dep_terminal, gate: f.dep_gate }),
    arrival: endpoint(
      f.arr_icao,
      f.arr_iata,
      { local: f.arr_time, utc: f.arr_time_utc, estLocal: f.arr_estimated, estUtc: f.arr_estimated_utc, actLocal: f.arr_actual, actUtc: f.arr_actual_utc },
      { terminal: f.arr_terminal, gate: f.arr_gate, belt: f.arr_baggage },
    ),
    aircraft: f.reg_number || f.model || f.aircraft_icao ? { registration: blank(f.reg_number), modelName: blank(f.model) ?? blank(f.aircraft_icao) } : null,
    delayMinutes,
    arrivalDelayMinutes: delay(f.arr_delayed),
    mayBeCancelled: false,
    updatedAt: typeof f.updated === 'number' && Number.isFinite(f.updated) ? new Date(f.updated * 1000).toISOString() : new Date(fetchedAt).toISOString(),
    fetchedAt,
  };
}

/** Fetch and parse; null when AirLabs' closest flight is not the one asked for. */
export async function fetchAirLabsStatus(
  options: { key: string; flightNumber: string; date: string; from?: string | null; to?: string | null; now?: number },
  get: StatusFetch,
): Promise<FlightStatusReport | null> {
  const { url, headers } = airLabsRequest(options.key, options.flightNumber);
  const res = await get(url, { headers });
  // AirLabs explains its errors in the body: its code is more precise than the HTTP status.
  if (res.status < 200 || res.status >= 300) {
    const body = await res.json().catch(() => null);
    if (body && typeof body === 'object' && 'error' in body) return parseAirLabs(body, { date: options.date }, options.now ?? Date.now());
  }
  if (res.status === 401 || res.status === 403) throw new ProviderError('auth', `AirLabs rejected the key (HTTP ${res.status})`);
  if (res.status === 429) throw new ProviderError('quota', 'AirLabs rate limit reached (HTTP 429)');
  if (res.status === 404) return null;
  if (res.status < 200 || res.status >= 300) throw new ProviderError('http', `AirLabs HTTP ${res.status}`);
  return parseAirLabs(await res.json(), { date: options.date, from: options.from, to: options.to }, options.now ?? Date.now());
}

interface RawAirLabsRoute {
  flight_iata?: string | null;
  flight_icao?: string | null;
  cs_flight_iata?: string | null;
  dep_time?: string | null;
  arr_time?: string | null;
  days?: string[] | null;
  aircraft_icao?: string | null;
}

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/**
 * Regular flights of a route on the weekday of a date: GET /routes. A timetable without dates, so a
 * flight that is out of season can be listed; times are local to each airport.
 */
export async function fetchAirLabsRoute(options: { key: string; from: string; to: string; date: string }, get: StatusFetch): Promise<RouteFlight[]> {
  const param = (side: 'dep' | 'arr', code: string) => `${side}_${code.length === 3 ? 'iata' : 'icao'}=${encodeURIComponent(code)}`;
  const res = await get(`${AIRLABS_BASE}/routes?${param('dep', options.from)}&${param('arr', options.to)}&api_key=${encodeURIComponent(options.key.trim())}`, {
    headers: { Accept: 'application/json' },
  });
  const body = (await res.json().catch(() => null)) as { error?: { code?: string }; response?: RawAirLabsRoute[] | null } | null;
  if (body?.error) {
    const kind = ERRORS[body.error.code ?? ''];
    if (kind === null) return [];
    throw new ProviderError(kind ?? 'http', `AirLabs: ${body.error.code ?? 'error'}`, body.error.code === 'minute_limit_exceeded');
  }
  if (res.status < 200 || res.status >= 300) throw new ProviderError('http', `AirLabs HTTP ${res.status}`);
  const weekday = WEEKDAYS[new Date(`${options.date}T00:00:00Z`).getUTCDay()]!;
  const rows = (body?.response ?? []).filter((x) => !x.days?.length || x.days.includes(weekday));
  const operated = new Set(rows.filter((x) => !x.cs_flight_iata).map((x) => x.flight_iata));
  return rows.flatMap((x): RouteFlight[] => {
    const number = blank(x.flight_iata) ?? blank(x.flight_icao);
    if (!number || (x.cs_flight_iata && operated.has(x.cs_flight_iata))) return [];
    return [{ number, airline: null, departureAt: null, arrivalAt: null, departureLocal: blank(x.dep_time), arrivalLocal: blank(x.arr_time), aircraft: blank(x.aircraft_icao) }];
  });
}
