import { useRef, useState } from 'preact/hooks';
import { api, ApiError } from '../api.ts';
import { fill, number, t } from '../i18n.ts';
import { useShared } from '../store.ts';
import { Button, errorText } from '../ui.tsx';

interface Counts { flights: number; tracks: number; skipped: number }
const PIECE = 12 * 1024 * 1024;

/** Sends a data file in pieces: years of tracks do not fit in one request. */
async function sendFile(file: File): Promise<Counts> {
  let data: { formatVersion?: unknown; flights?: unknown; tracks?: unknown };
  try {
    data = JSON.parse(await file.text());
  } catch {
    throw new ApiError(400, 'invalid_import', '');
  }
  if (!data || !Array.isArray(data.flights) || !Array.isArray(data.tracks)) throw new ApiError(400, 'invalid_import', '');
  const total: Counts = { flights: 0, tracks: 0, skipped: 0 };
  const send = async (flights: string[], tracks: string[]) => {
    const body = `{"formatVersion":${JSON.stringify(data.formatVersion ?? null)},"flights":[${flights.join()}],"tracks":[${tracks.join()}]}`;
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
    for (const record of data[kind] as unknown[]) {
      const text = JSON.stringify(record);
      if (size + text.length > PIECE) await flush();
      piece.push(text);
      size += text.length;
    }
    await flush();
  }
  return total;
}

export function ImportButton() {
  const { reloadLibrary, tell } = useShared();
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const read = async (file: File) => {
    setBusy(true);
    try {
      const result = await sendFile(file);
      tell(fill(t.importDone, { flights: number(result.flights), tracks: number(result.tracks), skipped: number(result.skipped) }));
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
      <input ref={input} type="file" accept="application/json,.json" hidden onChange={(e) => {
        const file = e.currentTarget.files?.[0];
        e.currentTarget.value = '';
        if (file) void read(file);
      }} />
      <Button busy={busy} onClick={() => input.current?.click()}>{busy ? t.importing : t.importFile}</Button>
    </>
  );
}
