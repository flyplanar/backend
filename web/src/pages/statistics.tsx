import { geoNaturalEarth1, geoPath } from 'd3-geo';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { Columns } from '../charts.tsx';
import { countryName, findCountries, type Country } from '../countries.ts';
import type { LonLat } from '../geo.ts';
import { count, date, duration, fill, kilometers, number, t } from '../i18n.ts';
import { useShared } from '../store.ts';
import type { Trip } from '../trips.ts';

const EARTH = 40_075_017;
const MOON = 384_400_000;

function rank(trips: Trip[], keys: (trip: Trip) => (string | null | undefined)[]): [string, number][] {
  const totals = new Map<string, number>();
  for (const trip of trips) for (const key of new Set(keys(trip))) if (key) totals.set(key, (totals.get(key) ?? 0) + 1);
  return [...totals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

export function Statistics() {
  const { trips } = useShared();
  const past = useMemo(() => trips.filter((trip) => !trip.upcoming), [trips]);
  const years = useMemo(() => [...new Set(past.map((trip) => trip.date.slice(0, 4)))].sort().reverse(), [past]);
  const [year, setYear] = useState<string | null>(null);
  const shown = useMemo(() => (year ? past.filter((trip) => trip.date.startsWith(year)) : past), [past, year]);

  const [world, setWorld] = useState<{ all: Country[]; of: Map<string, Country> } | null>(null);
  useEffect(() => {
    const airports = new Map<string, LonLat>();
    for (const { flight, from, to } of past) if (flight && from && to) airports.set(flight.dep_code, from).set(flight.arr_code, to);
    let current = true;
    findCountries(airports).then((found) => { if (current) setWorld(found); }).catch(() => {});
    return () => { current = false; };
  }, [past]);

  if (!past.length) return <main class="page"><h1>{t.statistics}</h1><p class="lead">{t.statsEmpty}</p></main>;

  const total = shown.reduce((sum, trip) => sum + trip.distanceM, 0);
  const time = shown.reduce((sum, trip) => sum + trip.durationS, 0);
  const estimated = shown.filter((trip) => trip.durationEstimated).length;
  const around = total / EARTH;
  const visited = new Set(shown.flatMap(({ flight }) => (flight ? [world?.of.get(flight.dep_code), world?.of.get(flight.arr_code)] : [])).filter((c): c is Country => !!c));
  const flights = shown.filter((trip) => trip.flight);
  const byLength = [...flights].sort((a, b) => b.distanceM - a.distanceM);
  const airports = rank(flights, ({ flight }) => [flight!.dep_code, flight!.arr_code]);
  const names = new Map(flights.flatMap(({ flight }) => [[flight!.dep_code, flight!.dep_name], [flight!.arr_code, flight!.arr_name]] as [string, string][]));

  const first = Number(years.at(-1)), last = Number(years[0]);
  const rows = year
    ? Array.from({ length: 12 }, (_, i) => {
        const month = `${year}-${String(i + 1).padStart(2, '0')}`;
        return { label: date(`${month}-15`, { month: 'long' }), short: date(`${month}-15`, { month: 'narrow' }), value: shown.filter((trip) => trip.date.startsWith(month)).length };
      })
    : Array.from({ length: last - first + 1 }, (_, i) => {
        const label = String(first + i);
        return { label, short: last - first > 11 ? `’${label.slice(2)}` : label, value: past.filter((trip) => trip.date.startsWith(label)).length };
      });

  return (
    <main class="page wide">
      <div class="page-head">
        <h1>{t.statistics}</h1>
        <select aria-label={t.jumpToYear} value={year ?? ''} onChange={(e) => setYear(e.currentTarget.value || null)}>
          <option value="">{t.allTime}</option>
          {years.map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
      </div>
      <section class="totals">
        <p class="headline">{kilometers(total)}</p>
        <p class="lead">{around >= 1 ? fill(t.aroundEarth, { n: number(around, 1) }) : fill(t.toTheMoon, { n: number((total / MOON) * 100, 1) })}</p>
        <dl>
          <div><dt>{t.flights}</dt><dd>{number(shown.length)}</dd></div>
          <div><dt>{t.inTheAir}</dt><dd>{duration(time)}</dd></div>
          <div><dt>{t.airports}</dt><dd>{number(airports.length)}</dd></div>
          <div><dt>{t.countries}</dt><dd>{world ? number(visited.size) : ''}</dd></div>
        </dl>
      </section>
      {world ? <VisitedMap all={world.all} visited={visited} /> : <div class="visited-map" />}
      {rows.length > 1 ? <Columns title={year ? t.flightsPerMonth : t.flightsPerYear} rows={rows} unit={(n) => count(t.flightCount, n)} /> : null}
      <div class="rankings">
        <Ranking title={t.airports} rows={airports.map(([code, n]) => [`${code}  ${names.get(code) ?? ''}`, n])} />
        <Ranking title={t.routes} rows={rank(flights, ({ flight }) => [[flight!.dep_code, flight!.arr_code].sort().join(' – ')])} />
        <Ranking title={t.airlines} rows={rank(flights, ({ flight }) => [flight!.airline_name || flight!.carrier])} />
        <Ranking title={t.aircraftTypes} rows={rank(flights, ({ flight }) => [flight!.aircraft_type])} />
      </div>
      {byLength.length > 1 ? (
        <dl class="facts">
          {([[t.longest, byLength[0]!], [t.shortest, byLength.at(-1)!]] as const).map(([label, trip]) => (
            <div key={label}><dt>{label}</dt><dd><a href={trip.href}>{trip.flight!.dep_code} – {trip.flight!.arr_code}, {kilometers(trip.distanceM)}</a></dd></div>
          ))}
        </dl>
      ) : null}
      {estimated ? <p class="note">{count(t.estimatedNote, estimated)}</p> : null}
    </main>
  );
}

function Ranking({ title, rows }: { title: string; rows: [string, number][] }) {
  const [open, setOpen] = useState(false);
  if (!rows.length) return null;
  const max = rows[0]![1];
  return (
    <section class="ranking">
      <h2>{title}</h2>
      <ol>
        {rows.slice(0, open ? 100 : 5).map(([label, n]) => (
          <li key={label}><span class="rank-label">{label}</span><span class="rank-count">{number(n)}</span><i style={{ width: `${(n / max) * 100}%` }} /></li>
        ))}
      </ol>
      {rows.length > 5 ? <button type="button" class="text-button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? t.close : `+ ${number(rows.length - 5)}`}</button> : null}
    </section>
  );
}

function VisitedMap({ all, visited }: { all: Country[]; visited: Set<Country> }) {
  const paths = useMemo(() => {
    // Antarctica takes a fifth of the picture and has no scheduled flights.
    const land = all.filter((country) => country.id !== '010');
    const path = geoPath(geoNaturalEarth1().fitWidth(1000, { type: 'FeatureCollection', features: land })).digits(1);
    return { shapes: land.map((country) => ({ country, d: path(country) ?? '' })), height: Math.ceil(path.bounds({ type: 'FeatureCollection', features: land })[1][1]) };
  }, [all]);
  const names = [...visited].map(countryName).sort((a, b) => a.localeCompare(b));
  return (
    <figure class="visited">
      <svg class="visited-map" viewBox={`0 0 1000 ${paths.height}`} role="img" aria-label={`${t.visited}: ${names.join(', ')}`}>
        {paths.shapes.map(({ country, d }, i) => (
          <path key={i} d={d} class={visited.has(country) ? 'been' : ''}>{visited.has(country) ? <title>{countryName(country)}</title> : null}</path>
        ))}
      </svg>
      <figcaption><strong>{t.visited}</strong> {names.join(', ')}</figcaption>
    </figure>
  );
}
