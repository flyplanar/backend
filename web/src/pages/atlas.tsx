import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { api, type TrackBody, type TrackInfo } from '../api.ts';
import { Profile } from '../charts.tsx';
import { downloadTrack } from '../export.ts';
import { bearing, type LonLat } from '../geo.ts';
import { Globe } from '../globe.ts';
import { count, date, duration, fill, kilometers, language, meters, speed, t } from '../i18n.ts';
import { navigate } from '../router.ts';
import { useShared } from '../store.ts';
import { flightNumber, idsOf, type Trip } from '../trips.ts';
import { Button, errorText, Icon, Notice, useData } from '../ui.tsx';
import { ImportButton } from './import.tsx';

const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const hrefOf = (trips: Trip[], id: string) => trips.find((t) => t.id === id)?.href;

export function Atlas({ path }: { path: string }) {
  const { trips } = useShared();
  const [search, setSearch] = useState('');
  const selected = path === '/' ? null : (trips.find((trip) => trip.href === path) ?? null);
  const found = useMemo(() => {
    const words = plain(search).split(/\s+/).filter(Boolean);
    if (!words.length) return trips;
    return trips.filter(({ flight, date }) => {
      const text = plain([date, flight?.dep_code, flight?.dep_name, flight?.arr_code, flight?.arr_name, flight?.airline_name, flight?.aircraft_type,
        flight?.carrier, flight?.number, `${flight?.carrier ?? ''}${flight?.number ?? ''}`].join(' '));
      return words.every((word) => text.includes(word));
    });
  }, [trips, search]);

  const canvas = useRef<HTMLCanvasElement>(null);
  const globe = useRef<Globe | null>(null);
  const latest = useRef(trips);
  latest.current = trips;
  useEffect(() => {
    globe.current = new Globe(canvas.current!, (id) => { const href = hrefOf(latest.current, id); if (href) navigate(href); });
    return () => { globe.current?.destroy(); globe.current = null; };
  }, []);

  const shown = selected && !found.includes(selected) ? [selected] : found;
  useEffect(() => {
    globe.current?.setRoutes(shown.flatMap(({ id, from, to, flight, upcoming, tracks }) => (from && to ? [{
      id, from, to, planned: upcoming, fromCode: flight?.dep_code, toCode: flight?.arr_code,
      line: tracks.length === 1 && tracks[0]!.preview.length > 1 ? tracks[0]!.preview : undefined,
    }] : [])));
  }, [shown]);

  const everything = () => found.flatMap(({ from, to }) => (from && to ? [from, to] : []));
  const first = useRef(true);
  useEffect(() => {
    globe.current?.select(selected?.id ?? null, null);
    globe.current?.setCursor(null);
    const points = selected ? [selected.from, selected.to, ...selected.tracks.flatMap((track) => track.preview)].filter((p): p is LonLat => p !== null) : everything();
    globe.current?.focus(points, { immediate: first.current, maxZoom: selected ? 60 : 6 });
    first.current = false;
  }, [selected?.id, selected ? '' : search]);

  return (
    <main class={path === '/' ? 'atlas' : 'atlas with-flight'}>
      <div class="map">
        <canvas ref={canvas} tabIndex={0} role="application" aria-label={t.mapLabel} />
        <div class="map-tools">
          <button type="button" aria-label={t.zoomIn} title={t.zoomIn} onClick={() => globe.current?.zoomBy(1.6)}><Icon name="plus" /></button>
          <button type="button" aria-label={t.zoomOut} title={t.zoomOut} onClick={() => globe.current?.zoomBy(1 / 1.6)}><Icon name="minus" /></button>
          <button type="button" aria-label={t.wholeGlobe} title={t.wholeGlobe} onClick={() => globe.current?.focus(everything(), { maxZoom: 1 })}><Icon name="globe" /></button>
        </div>
      </div>
      <div class="panel">
        {selected ? <Detail key={selected.id} trip={selected} globe={globe} /> : path === '/' ? <Logbook trips={found} total={trips.length} search={search} onSearch={setSearch} /> : <NotHere />}
      </div>
    </main>
  );
}

function NotHere() {
  return (
    <div class="empty">
      <h1>{t.notFound}</h1>
      <p>{t.notFoundBody}</p>
      <a class="button plain" href="/">{t.allFlights}</a>
    </div>
  );
}

function Logbook({ trips, total, search, onSearch }: { trips: Trip[]; total: number; search: string; onSearch: (value: string) => void }) {
  const { trash } = useShared();
  if (!total) {
    return (
      <div class="empty">
        <h1>{t.emptyTitle}</h1>
        <p>{t.emptyBody}</p>
        <a class="button primary" href="/phones">{t.connectPhone}</a>
        <ImportButton />
        {trash.length ? <a class="quiet-link" href="/trash">{t.trash}</a> : null}
      </div>
    );
  }
  // The next departure first, then the past, latest first.
  const upcoming = trips.filter((trip) => trip.upcoming).reverse();
  const years = Map.groupBy(trips.filter((trip) => !trip.upcoming), (trip) => trip.date.slice(0, 4));
  return (
    <>
      <div class="logbook-head">
        <input type="search" value={search} placeholder={t.search} aria-label={t.search} onInput={(e) => onSearch(e.currentTarget.value)} />
        {years.size > 1 ? (
          <nav class="years" aria-label={t.jumpToYear}>
            {[...years.keys()].map((year) => (
              <button key={year} type="button" onClick={() => document.getElementById(`y${year}`)?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })}>{year}</button>
            ))}
          </nav>
        ) : null}
      </div>
      {trips.length === 0 ? (
        <div class="empty"><p>{t.noMatch}</p><Button onClick={() => onSearch('')}>{t.clearSearch}</Button></div>
      ) : null}
      {upcoming.length ? <Section id="upcoming" title={t.upcoming} trips={upcoming} /> : null}
      {[...years].map(([year, list]) => <Section key={year} id={`y${year}`} title={year} trips={list} />)}
      <a class="quiet-link" href="/trash">{t.trash}</a>
    </>
  );
}

function Section({ id, title, trips }: { id: string; title: string; trips: Trip[] }) {
  return (
    <section class="year" id={id}>
      <h2><span>{title}</span><small>{count(t.flightCount, trips.length)}</small></h2>
      <ul>{trips.map((trip) => <Row key={trip.id} trip={trip} />)}</ul>
    </section>
  );
}

function Row({ trip }: { trip: Trip }) {
  const { flight } = trip;
  const recorded = trip.tracks.length > 0;
  return (
    <li>
      <a class="row" href={trip.href}>
        <time dateTime={trip.date}><b>{date(trip.date, { day: 'numeric' })}</b>{date(trip.date, { month: 'short' })}</time>
        <span class="row-main">
          <span class="codes">
            {flight ? <>{flight.dep_code}<i class={recorded ? 'leg flown' : trip.upcoming ? 'leg planned' : 'leg'} title={recorded ? t.recorded : undefined} />{flight.arr_code}</> : t.recordedTrack}
          </span>
          <span class="cities">{flight ? fill(t.to, { from: flight.dep_name, to: flight.arr_name }) : kilometers(trip.distanceM)}</span>
          {recorded && flight ? <span class="visually-hidden">{t.recorded}</span> : null}
        </span>
        <span class="row-side">{flightNumber(flight) ?? ''}<small>{trip.durationEstimated ? kilometers(trip.distanceM) : duration(trip.durationS)}</small></span>
      </a>
    </li>
  );
}

function Detail({ trip, globe }: { trip: Trip; globe: { current: Globe | null } }) {
  const { reloadLibrary, tell } = useShared();
  const { flight } = trip;
  const tracks = [...trip.tracks].sort((a, b) => b.points - a.points);
  const [trackId, setTrackId] = useState(tracks[0]?.id ?? null);
  const info = tracks.find((track) => track.id === trackId) ?? null;
  const best = (key: 'maxAltitudeM' | 'maxGroundSpeedMps') => tracks.reduce<number | null>((max, { summary }) => (summary?.[key] == null ? max : Math.max(max ?? 0, summary[key]!)), null);
  const altitude = best('maxAltitudeM');
  const top = best('maxGroundSpeedMps');
  const facts: [string, string][] = [
    [t.distance, kilometers(trip.distanceM)],
    [trip.durationEstimated ? `${t.duration} (${t.estimated})` : t.duration, duration(trip.durationS)],
    ...(altitude ? [[t.maxAltitude, meters(altitude)] as [string, string]] : []),
    ...(top ? [[t.maxSpeed, speed(top)] as [string, string]] : []),
    ...(flight?.airline_name || flight?.carrier ? [[t.airline, flight.airline_name || flight.carrier!] as [string, string]] : []),
    ...(flight?.aircraft_type ? [[t.aircraft, flight.aircraft_type] as [string, string]] : []),
    ...(flight?.seat ? [[t.seat, flight.seat] as [string, string]] : []),
  ];
  const name = flight ? `${flight.dep_code}-${flight.arr_code} ${trip.date}` : `Planar ${trip.date}`;
  const remove = async () => {
    const ids = idsOf([trip]);
    try {
      await api('POST', '/library/trash', ids);
      navigate('/');
      await reloadLibrary();
      tell(t.trashed, async () => { await api('POST', '/library/restore', ids); await reloadLibrary(); navigate(trip.href); });
    } catch (error) {
      tell(errorText(error));
    }
  };
  return (
    <article class="flight">
      <a class="back" href="/"><Icon name="back" />{t.allFlights}</a>
      <header>
        <h1>{flight ? <><span>{flight.dep_code}</span><i class={info ? 'leg flown' : trip.upcoming ? 'leg planned' : 'leg'} /><span>{flight.arr_code}</span></> : t.recordedTrack}</h1>
        {flight ? <p class="route-names">{fill(t.to, { from: flight.dep_name, to: flight.arr_name })}</p> : null}
        <p class="when"><span>{date(trip.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</span>{flightNumber(flight) ? <b>{flightNumber(flight)}</b> : null}</p>
      </header>
      {tracks.length > 1 ? (
        <div class="segments" role="group" aria-label={t.recordedTrack}>
          {tracks.map((track) => (
            <button key={track.id} type="button" aria-pressed={track.id === trackId} onClick={() => setTrackId(track.id)}>
              {new Date(track.startedAt).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })}
            </button>
          ))}
        </div>
      ) : null}
      {info ? <Replay key={info.id} info={info} name={name} globe={globe} /> : trip.upcoming ? null : <p class="hint">{t.trackOnlyPlanned}</p>}
      <dl class="facts">{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <Button kind="danger" onClick={() => void remove()}>{t.moveToTrash}</Button>
    </article>
  );
}

const REPLAY_MS = 24_000;

function Replay({ info, name, globe }: { info: TrackInfo; name: string; globe: { current: Globe | null } }) {
  const track = useData(() => api<TrackBody>('GET', `/tracks/${info.id}`), [info.id]);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const points = track.data?.points;
  const line = useMemo(() => points?.lon.map((lon, i): LonLat => [lon, points.lat[i]!]) ?? null, [points]);

  useEffect(() => {
    if (line && line.length > 1) globe.current?.select(info.flightId ?? info.id, line);
  }, [line]);
  useEffect(() => {
    if (!line?.length || !points) return;
    const at = line[index]!;
    const next = line[Math.min(index + 1, line.length - 1)]!, before = line[Math.max(0, index - 1)]!;
    const heading = points.track_deg[index] ?? (index < line.length - 1 ? bearing(at, next) : bearing(before, at));
    globe.current?.setCursor(at, heading);
  }, [line, index]);
  useEffect(() => {
    if (!playing || !points) return;
    const start = points.t[0]!, span = points.t.at(-1)! - start;
    const origin = performance.now() - ((points.t[index]! - start) / span) * REPLAY_MS;
    let i = index;
    let frame = requestAnimationFrame(function step(now) {
      const time = start + ((now - origin) / REPLAY_MS) * span;
      while (i < points.t.length - 1 && points.t[i + 1]! <= time) i += 1;
      setIndex(i);
      if (i >= points.t.length - 1) setPlaying(false);
      else frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  if (track.error) return <div class="replay"><Notice tone="wrong">{t.trackError}</Notice><Button onClick={() => void track.reload()}>{t.retry}</Button></div>;
  if (!points) return <div class="replay loading-track" role="status">{t.loading}</div>;
  if (points.t.length < 2) return null;
  const pick = (next: number) => { setPlaying(false); setIndex(next); };
  const has = (values: (number | null)[]) => values.some((v) => v !== null);
  const elapsed = duration((points.t[index]! - points.t[0]!) / 1000);
  const clock = `${new Date(points.t[index]!).toISOString().slice(11, 16)} UTC`;
  return (
    <div class="replay">
      <div class="player">
        <button type="button" class="play" aria-label={playing ? t.pause : t.play} title={playing ? t.pause : t.play} onClick={() => {
          if (!playing && index >= points.t.length - 1) setIndex(0);
          setPlaying(!playing);
        }}><Icon name={playing ? 'pause' : 'play'} /></button>
        <input type="range" min={0} max={points.t.length - 1} value={index} style={{ '--done': `${(index / (points.t.length - 1)) * 100}%` }} aria-label={t.position} aria-valuetext={`${elapsed}, ${clock}`} onInput={(e) => pick(Number(e.currentTarget.value))} />
        <span class="clock">{clock}<small>{elapsed}</small></span>
      </div>
      {has(points.alt_gnss_m) ? <Profile title={t.altitude} times={points.t} values={points.alt_gnss_m} index={index} onIndex={pick} format={meters} /> : null}
      {has(points.ground_speed_mps) ? <Profile title={t.speed} times={points.t} values={points.ground_speed_mps.map((v) => (v === null ? null : v * 3.6))} index={index} onIndex={pick} format={(v) => speed(v / 3.6)} /> : null}
      <div class="downloads"><span>{t.downloadTrack}</span>
        {(['gpx', 'kml', 'csv'] as const).map((format) => <button key={format} type="button" onClick={() => downloadTrack(name, track.data!, format)}>{format.toUpperCase()}</button>)}
      </div>
    </div>
  );
}
