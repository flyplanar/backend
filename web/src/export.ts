import type { TrackBody } from './api.ts';

const xml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const iso = (time: number) => new Date(time).toISOString();

function gpx(name: string, { points: p }: TrackBody): string {
  const rows = p.t.map((time, i) => {
    const altitude = p.alt_gnss_m[i];
    return `<trkpt lat="${p.lat[i]}" lon="${p.lon[i]}">${altitude == null ? '' : `<ele>${altitude.toFixed(1)}</ele>`}<time>${iso(time)}</time></trkpt>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Planar" xmlns="http://www.topografix.com/GPX/1/1">\n<trk><name>${xml(name)}</name><trkseg>\n${rows.join('\n')}\n</trkseg></trk>\n</gpx>\n`;
}

function kml(name: string, { points: p }: TrackBody): string {
  const rows = p.t.map((time, i) => `<when>${iso(time)}</when><gx:coord>${p.lon[i]} ${p.lat[i]}${p.alt_gnss_m[i] == null ? '' : ` ${p.alt_gnss_m[i]!.toFixed(1)}`}</gx:coord>`);
  // Without an altitude mode, viewers lay the flight on the ground.
  return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">\n<Document><name>${xml(name)}</name><Placemark><name>${xml(name)}</name><gx:Track><altitudeMode>absolute</altitudeMode>\n${rows.join('\n')}\n</gx:Track></Placemark></Document>\n</kml>\n`;
}

function csv({ points: p }: TrackBody): string {
  const columns = ['lat', 'lon', 'alt_gnss_m', 'ground_speed_mps', 'track_deg', 'vertical_speed_mps', 'pressure_hpa', 'h_accuracy_m', 'source', 'phase'] as const;
  return `${['time', ...columns].join(',')}\n${p.t.map((time, i) => [iso(time), ...columns.map((c) => p[c][i] ?? '')].join(',')).join('\n')}\n`;
}

export function downloadTrack(name: string, track: TrackBody, format: 'gpx' | 'kml' | 'csv'): void {
  const [content, type] = format === 'gpx' ? [gpx(name, track), 'application/gpx+xml'] : format === 'kml' ? [kml(name, track), 'application/vnd.google-earth.kml+xml'] : [csv(track), 'text/csv'];
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${name.replace(/[^\p{L}\p{N}-]+/gu, '_')}.${format}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
