import { useState } from 'preact/hooks';
import { api } from '../api.ts';
import { ago, fill, t } from '../i18n.ts';
import { Button, Confirm, Copyable, Dialog, Failure, Field, Group, Loading, Notice, useData, useTask } from '../ui.tsx';

interface Device {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt: number | null;
  lastBackupAt: number | null;
}

export function Phones() {
  const devices = useData(() => api<{ devices: Device[] }>('GET', '/devices'));
  const [leaving, setLeaving] = useState<Device | null>(null);
  const [adding, setAdding] = useState(false);
  const list = devices.data?.devices;
  return (
    <main class="page">
      <h1>{t.phones}</h1>
      <p class="lead">{t.phonesIntro}</p>
      {devices.error ? <Failure message={devices.error} onRetry={() => void devices.reload()} /> : !list ? <Loading /> : (
        <Group>
          {list.length ? list.map((device) => (
            <div class="line" key={device.id}>
              <div>
                <strong>{device.name}</strong>
                <p class="hint">{device.lastBackupAt ? fill(t.lastBackup, { when: ago(device.lastBackupAt) }) : t.neverBackedUp}</p>
              </div>
              <Button onClick={() => setLeaving(device)}>{t.disconnect}</Button>
            </div>
          )) : <p class="line">{t.noPhones}</p>}
        </Group>
      )}
      <Group title={t.connectPhone}>
        <div class="block"><p>{t.howToConnect}</p><Copyable value={location.origin} label={t.publicUrl} /></div>
        <div class="line">
          <div><strong>{t.tokenTitle}</strong><p class="hint">{t.tokenBody}</p></div>
          <Button onClick={() => setAdding(true)}>{t.createToken}</Button>
        </div>
      </Group>
      <Group title={t.restoreTitle}><p class="block">{t.restoreBody}</p></Group>
      {leaving ? (
        <Confirm title={fill(t.disconnectTitle, { name: leaving.name })} body={t.disconnectBody} action={t.disconnect} onClose={() => setLeaving(null)}
          onConfirm={async () => { await api('DELETE', `/devices/${leaving.id}`); await devices.reload(); }} />
      ) : null}
      {adding ? <TokenDialog onClose={() => { setAdding(false); void devices.reload(); }} /> : null}
    </main>
  );
}

function TokenDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [token, setToken] = useState<string | null>(null);
  const task = useTask();
  return (
    <Dialog title={t.tokenTitle} onClose={onClose}>
      {token ? (
        <><p>{t.tokenOnce}</p><Copyable value={token} label={t.tokenTitle} /><div class="actions"><Button kind="primary" onClick={onClose}>{t.close}</Button></div></>
      ) : (
        <form onSubmit={(event) => {
          event.preventDefault();
          void task.run(async () => setToken((await api<{ token: string }>('POST', '/devices', { name })).token));
        }}>
          <Field label={t.tokenName} value={name} onInput={setName} required />
          {task.error ? <Notice tone="wrong">{task.error}</Notice> : null}
          <div class="actions"><Button onClick={onClose}>{t.cancel}</Button><Button kind="primary" type="submit" busy={task.busy}>{t.createToken}</Button></div>
        </form>
      )}
    </Dialog>
  );
}
