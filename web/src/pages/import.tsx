import { useRef, useState } from 'preact/hooks';
import { api, type FlightData } from '../api.ts';
import airportsUrl from '../airports.json?url';
import { readImportFile, type AirportFile } from '../flight-import.ts';
import { fill, number, t } from '../i18n.ts';
import { useShared } from '../store.ts';
import { Button, errorText } from '../ui.tsx';

interface Counts { flights: number; tracks: number; skipped: number }
const PIECE = 12 * 1024 * 1024;

/** Only downloaded to read the file of another app. */
async function loadAirports(): Promise<AirportFile> {
  const response = await fetch(airportsUrl);
  if (!response.ok) throw new Error(`airports: ${response.status}`);
  return response.json();
}

/** Sends a data file in pieces: years of tracks do not fit in one request. */
async function sendFile(file: File, existing: FlightData[]): Promise<Counts> {
  const data = await readImportFile(file, loadAirports, existing);
  const total: Counts = { flights: 0, tracks: 0, skipped: 0 };
  const send = async (flights: string[], tracks: string[]) => {
    const body = `{"formatVersion":${JSON.stringify(data.formatVersion)},"flights":[${flights.join()}],"tracks":[${tracks.join()}]}`;
    const saved = await api<Counts>('POST', '/import', body);
    for (const key of ['flights', 'tracks', 'skipped'] as const) total[key] += saved[key];
  };
  for (const kind of ['flights', 'tracks'] as const) {
    let piece: string[] = [];
    let size = 0;
    const flush = async () => {
      if (piece.length) await (kind === 'flights' ? send(piece, []) : send([], piece));
      piece = [];
      size = 0;
    };
    for (const record of data[kind]) {
      const text = JSON.stringify(record);
      if (size + text.length > PIECE) await flush();
      piece.push(text);
      size += text.length;
    }
    await flush();
  }
  total.skipped += data.skipped;
  return total;
}

export function ImportButton() {
  const { library, reloadLibrary, tell } = useShared();
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const read = async (file: File) => {
    setBusy(true);
    try {
      const result = await sendFile(file, library.flights.map(({ data }) => data));
      const done = fill(t.importDone, { flights: number(result.flights), tracks: number(result.tracks) });
      tell(result.skipped ? `${done} ${fill(t.importSkipped, { skipped: number(result.skipped) })}` : done);
    } catch (error) {
      tell(errorText(error));
    } finally {
      // Also after a failure: the first pieces may already be saved.
      await reloadLibrary();
      setBusy(false);
    }
  };
  return (
    <>
      <input ref={input} type="file" accept="application/json,.json,text/csv,.csv,text/plain,.txt" hidden onChange={(e) => {
        const file = e.currentTarget.files?.[0];
        e.currentTarget.value = '';
        if (file) void read(file);
      }} />
      <Button busy={busy} onClick={() => input.current?.click()}>{busy ? t.importing : t.importFile}</Button>
    </>
  );
}
