import { useState } from 'preact/hooks';
import { api } from '../api.ts';
import { count, date, fill, t } from '../i18n.ts';
import { useShared } from '../store.ts';
import { idsOf, type Trip } from '../trips.ts';
import { Button, Confirm, Icon, Notice, useTask } from '../ui.tsx';

export function Trash() {
  const { trash, library, reloadLibrary } = useShared();
  const [erasing, setErasing] = useState<Trip[] | null>(null);
  const task = useTask();
  return (
    <main class="page">
      <a class="back" href="/"><Icon name="back" />{t.allFlights}</a>
      <div class="page-head">
        <h1>{t.trash}</h1>
        {trash.length ? <Button kind="danger" onClick={() => setErasing(trash)}>{t.eraseAll}</Button> : null}
      </div>
      <p class="lead">{count(t.trashIntro, library.trashDays)}</p>
      {task.error ? <Notice tone="wrong">{task.error}</Notice> : null}
      {trash.length === 0 ? <p class="nothing">{t.trashEmpty}</p> : (
        <div class="group"><div class="rows">
          {trash.map((trip) => (
            <div class="line" key={trip.id}>
              <div>
                <strong>{trip.flight ? `${trip.flight.dep_code} – ${trip.flight.arr_code}` : t.recordedTrack}</strong>
                <p class="hint">{trip.flight ? `${fill(t.to, { from: trip.flight.dep_name, to: trip.flight.arr_name })}, ` : ''}{date(trip.date, { dateStyle: 'medium' })}</p>
              </div>
              <div class="line-actions">
                <Button disabled={task.busy} onClick={() => void task.run(async () => { await api('POST', '/library/restore', idsOf([trip])); await reloadLibrary(); })}>{t.putBack}</Button>
                <Button kind="danger" onClick={() => setErasing([trip])}>{t.eraseNow}</Button>
              </div>
            </div>
          ))}
        </div></div>
      )}
      {erasing ? (
        <Confirm title={count(t.eraseTitle, erasing.length)} body={t.eraseBody} action={t.eraseNow} onClose={() => setErasing(null)}
          onConfirm={async () => { await api('POST', '/library/erase', idsOf(erasing)); await reloadLibrary(); }} />
      ) : null}
    </main>
  );
}
