import { useRef, useState } from 'preact/hooks';
import { api } from '../api.ts';
import { fill, number, t } from '../i18n.ts';
import { useShared } from '../store.ts';
import { Button, errorText } from '../ui.tsx';

export function ImportButton() {
  const { reloadLibrary, tell } = useShared();
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const read = async (file: File) => {
    setBusy(true);
    try {
      const result = await api<{ flights: number; tracks: number; skipped: number }>('POST', '/import', await file.text());
      await reloadLibrary();
      tell(fill(t.importDone, { flights: number(result.flights), tracks: number(result.tracks), skipped: number(result.skipped) }));
    } catch (error) {
      tell(errorText(error));
    } finally {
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
