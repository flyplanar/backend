import type { FlightData, Library, TrackInfo } from './api.ts';
import { distance, type LonLat } from './geo.ts';

/** One line of the logbook: a flight, its recorded track, or both. */
export interface Trip {
  id: string;
  href: string;
  flight: FlightData | null;
  tracks: TrackInfo[];
  /** Local date of departure, YYYY-MM-DD. */
  date: string;
  sortKey: string;
  upcoming: boolean;
  from: LonLat | null;
  to: LonLat | null;
  distanceM: number;
  durationS: number;
  /** The duration comes from the distance: nothing recorded it. */
  durationEstimated: boolean;
  deletedAt: number | null;
  flightId: string | null;
}

const day = (time: number) => new Date(time - new Date(time).getTimezoneOffset() * 60_000).toISOString().slice(0, 10);

/** Block time guessed from the distance: 30 min of climb, approach and taxi, then 830 km/h. */
const estimate = (meters: number) => 1800 + meters / 230;

/** A cancelled flight was not flown, unless a track says otherwise: like the app, the logbook leaves it out. */
export function buildTrips(library: Library): { trips: Trip[]; trash: Trip[] } {
  const today = day(Date.now());
  const byFlight = Map.groupBy(library.tracks.filter((t) => !t.simulated && t.flightId), (t) => t.flightId!);
  const used = new Set<string>();
  const all: Trip[] = library.flights.map(({ id, data, deletedAt }) => {
    const tracks = (byFlight.get(id) ?? []).filter((t) => (t.deletedAt === null) === (deletedAt === null));
    for (const track of tracks) used.add(track.id);
    const from: LonLat = [data.dep_lon, data.dep_lat];
    const to: LonLat = [data.arr_lon, data.arr_lat];
    const direct = distance(from, to);
    const recorded = tracks.reduce((sum, t) => sum + (t.summary?.distanceM ?? 0), 0);
    const airborne = tracks.reduce((sum, t) => sum + (t.summary?.airborneS ?? 0), 0);
    const flown = data.dep_actual_at && data.arr_actual_at ? Math.max(0, data.arr_actual_at - data.dep_actual_at) / 1000 : 0;
    const known = airborne || flown || (data.duration_min ?? 0) * 60;
    return {
      id, href: `/flights/${id}`, flight: data, tracks, date: data.departure_date,
      sortKey: `${data.departure_date} ${String(data.departure_at ?? tracks[0]?.startedAt ?? 0).padStart(15, '0')}`,
      upcoming: data.departure_date >= today && tracks.length === 0,
      from, to,
      // A recording that stopped early must not shorten the flight.
      distanceM: Math.max(recorded, direct),
      durationS: known || estimate(direct), durationEstimated: !known, deletedAt, flightId: id,
    };
  });
  for (const track of library.tracks) {
    if (track.simulated || used.has(track.id)) continue;
    all.push({
      id: track.id, href: `/tracks/${track.id}`, flight: null, tracks: [track], date: day(track.startedAt),
      sortKey: `${day(track.startedAt)} ${String(track.startedAt).padStart(15, '0')}`, upcoming: false,
      from: track.preview[0] ?? null, to: track.preview.at(-1) ?? null,
      distanceM: track.summary?.distanceM ?? 0, durationS: track.summary?.airborneS ?? (track.endedAt - track.startedAt) / 1000,
      durationEstimated: false, deletedAt: track.deletedAt, flightId: null,
    });
  }
  all.sort((a, b) => (a.sortKey < b.sortKey ? 1 : -1));
  return { trips: all.filter((t) => t.deletedAt === null && !(t.flight?.cancelled_at && t.tracks.length === 0)), trash: all.filter((t) => t.deletedAt !== null) };
}

export const flightNumber = (flight: FlightData | null) => (flight?.number ? `${flight.carrier ?? ''} ${flight.number}`.trim() : null);

export function idsOf(trips: Trip[]): { flights: string[]; tracks: string[] } {
  return { flights: trips.flatMap((t) => t.flightId ?? []), tracks: trips.flatMap((t) => t.tracks.map((track) => track.id)) };
}
