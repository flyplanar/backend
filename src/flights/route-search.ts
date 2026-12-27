/**
 * Flights of a route on a day, to find the number of a flight known only by its airports and date.
 * The app has its own copy for people who use a key without an instance.
 */
import { AERODATABOX_GATEWAY_CONFIG, aeroDataBoxReport, assertAeroDataBoxOk, type AeroDataBoxGateway, type RawAeroDataBoxFlight, type StatusFetch, type StatusProviderId } from './aerodatabox.ts';
import { fetchAirLabsRoute } from './airlabs.ts';
import { fetchFlightAwareRoute } from './flightaware.ts';

export interface RouteFlight {
  /** "AF1234". */
  number: string;
  airline: string | null;
  departureAt: number | null;
  arrivalAt: number | null;
  /** "HH:MM" at each airport, when the provider gives them. */
  departureLocal: string | null;
  arrivalLocal: string | null;
  aircraft: string | null;
}

export interface RouteQuery {
  key: string;
  gateway: AeroDataBoxGateway;
  /** Airport codes, IATA when there is one. */
  from: string;
  to: string;
  /** Local departure date, "YYYY-MM-DD". */
  date: string;
  now: number;
}

/** The airport board of AeroDataBox covers 12 hours at most: two requests make a day. */
async function fetchAeroDataBoxRoute(query: RouteQuery, get: StatusFetch): Promise<RouteFlight[]> {
  const g = AERODATABOX_GATEWAY_CONFIG[query.gateway];
  const codeType = query.from.length === 3 ? 'iata' : 'icao';
  const flags = 'direction=Departure&withLeg=true&withCancelled=true&withCodeshared=false&withCargo=false&withPrivate=false&withLocation=false';
  const out: RouteFlight[] = [];
  for (const [start, end] of [['00:00', '11:59'], ['12:00', '23:59']] as const) {
    const url = `${g.base}/flights/airports/${codeType}/${encodeURIComponent(query.from)}/${query.date}T${start}/${query.date}T${end}?${flags}`;
    const res = await get(url, { headers: { Accept: 'application/json', ...g.headers(query.key.trim()) } });
    if (res.status === 204 || res.status === 404) continue;
    assertAeroDataBoxOk(res.status);
    const departures = ((await res.json()) as { departures?: RawAeroDataBoxFlight[] | null } | null)?.departures;
    for (const raw of departures ?? []) {
      const airport = raw?.arrival?.airport;
      const wanted = query.to.toUpperCase();
      if (!raw?.number || (airport?.iata?.toUpperCase() !== wanted && airport?.icao?.toUpperCase() !== wanted)) continue;
      const report = aeroDataBoxReport(raw, query.now);
      const at = (iso: string | null) => (iso ? Date.parse(iso) : null);
      out.push({
        number: raw.number.replace(/\s+/g, ''),
        airline: report.airline,
        departureAt: at(report.departure.gateTime.scheduled),
        arrivalAt: at(report.arrival.gateTime.scheduled),
        departureLocal: report.departure.scheduledLocal,
        arrivalLocal: report.arrival.scheduledLocal,
        aircraft: report.aircraft?.modelName ?? null,
      });
    }
  }
  return out;
}

/** Same number listed twice (a board and its update), then by departure time. */
function tidy(flights: readonly RouteFlight[]): RouteFlight[] {
  const byNumber = new Map<string, RouteFlight>();
  for (const flight of flights) if (!byNumber.has(flight.number)) byNumber.set(flight.number, flight);
  const order = (f: RouteFlight) => f.departureLocal ?? '99:99';
  return [...byNumber.values()].sort((a, b) =>
    a.departureAt !== null && b.departureAt !== null ? a.departureAt - b.departureAt : order(a).localeCompare(order(b)));
}

export async function searchRoute(provider: StatusProviderId, query: RouteQuery, get: StatusFetch): Promise<RouteFlight[]> {
  switch (provider) {
    case 'flightaware':
      return tidy(await fetchFlightAwareRoute(query, get));
    case 'aerodatabox':
      return tidy(await fetchAeroDataBoxRoute(query, get));
    case 'airlabs':
      return tidy(await fetchAirLabsRoute(query, get));
  }
}
