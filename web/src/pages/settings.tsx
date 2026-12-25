import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { api, ApiError, type User } from '../api.ts';
import { ago, bytes, count, fill, language, moment, number, t } from '../i18n.ts';
import { navigate } from '../router.ts';
import { useShared } from '../store.ts';
import { Button, Confirm, Copyable, Dialog, errorText, Failure, Field, Group, Loading, Notice, PemField, Select, Switch, useData, useTask } from '../ui.tsx';
import { ImportButton } from './import.tsx';

export function Settings({ path, query }: { path: string; query: URLSearchParams }) {
  const { session } = useShared();
  const admin = session.user.role === 'admin';
  const pages = [
    ['/account', t.account, <Account query={query} />],
    ...(admin ? [
      ['/settings/general', t.general, <General />], ['/settings/https', t.https, <Https />], ['/settings/sign-in', t.signInSettings, <SignIn />], ['/settings/flight-data', t.flightData, <FlightData />],
      ['/settings/backup', t.backup, <Backup />], ['/settings/people', t.people, <People />], ['/settings/activity', t.activity, <Activity />],
    ] as const : []),
  ] as const;
  const page = pages.find(([href]) => href === path);
  useEffect(() => { if (!page) navigate('/account', true); }, [page]);
  return (
    <main class="page">
      <h1>{t.settings}</h1>
      {admin ? <nav class="tabs">{pages.map(([href, label]) => <a key={href} href={href} aria-current={href === path ? 'page' : undefined} ref={(link) => { if (link && href === path) link.parentElement!.scrollLeft = link.offsetLeft - 40; }}>{label}</a>)}</nav> : null}
      <div key={path}>{page?.[2]}</div>
    </main>
  );
}

interface WebSession { id: string; method: string; userAgent: string; createdAt: number; lastSeenAt: number; current: boolean }

function browserName(agent: string): string {
  const browser = /Edg\//.test(agent) ? 'Edge' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : null;
  const system = /iPhone/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad' : /Android/.test(agent) ? 'Android' : /Mac OS X/.test(agent) ? 'macOS' : /Windows/.test(agent) ? 'Windows' : /Linux/.test(agent) ? 'Linux' : null;
  return [browser, system].filter(Boolean).join(', ') || agent.slice(0, 40) || '?';
}

function Account({ query }: { query: URLSearchParams }) {
  const { session, library, reloadSession, signOut, changeLanguage, tell } = useShared();
  const { user } = session;
  const sessions = useData(() => api<{ sessions: WebSession[] }>('GET', '/account/sessions'));
  const [name, setName] = useState(user.name);
  const [password, setPassword] = useState<{ current: string; next: string } | null>(null);
  const task = useTask();
  const passwordTask = useTask();
  const code = query.get('error');
  const { bytes: used, quotaBytes } = library.usage;
  return (
    <>
      {query.has('linked') ? <Notice tone="good">{t.linked}</Notice> : null}
      {code ? <Notice tone="wrong">{t.errors[code] ?? t.errors.oidc_failed}</Notice> : null}
      {task.error ? <Notice tone="wrong">{task.error}</Notice> : null}
      <Group>
        <form class="inline-form" onSubmit={(event) => {
          event.preventDefault();
          void task.run(async () => { await api('PATCH', '/account', { name }); await reloadSession(); tell(t.saved); });
        }}>
          <Field label={t.name} value={name} onInput={setName} autocomplete="name" hint={user.email} required />
          <Button type="submit" disabled={name.trim() === user.name || !name.trim()} busy={task.busy}>{t.save}</Button>
        </form>
        <Select label={t.language} value={language} options={[{ value: 'en', label: 'English' }, { value: 'fr', label: 'Français' }]} onChange={changeLanguage} />
      </Group>
      <Group title={t.signInSettings}>
        <div class="line">
          <strong>{t.password}</strong>
          <Button onClick={() => { passwordTask.setError(null); setPassword({ current: '', next: '' }); }}>{user.hasPassword ? t.changePassword : t.setPassword}</Button>
        </div>
        {session.oidc || user.oidcLinked ? (
          <div class="line">
            <div><strong>{session.oidc?.label || t.oidc}</strong><p class="hint">{user.oidcLinked ? t.ssoLinked : t.ssoNotLinked}</p></div>
            {user.oidcLinked
              ? <Button busy={task.busy} onClick={() => void task.run(async () => { await api('DELETE', '/account/oidc'); await reloadSession(); })}>{t.unlink}</Button>
              : <a class="button plain" href="/api/oidc/start?link=1">{t.link}</a>}
          </div>
        ) : null}
      </Group>
      <Group title={t.yourData}>
        <div class="block">
          <p>{quotaBytes ? fill(t.usedOf, { used: bytes(used), total: bytes(quotaBytes) }) : fill(t.used, { used: bytes(used) })}</p>
          {quotaBytes ? <meter min={0} max={quotaBytes} high={quotaBytes * 0.9} value={used} aria-label={t.yourData} /> : null}
        </div>
        <div class="line"><div><strong>{t.exportData}</strong><p class="hint">{t.exportHint}</p></div><a class="button plain" href="/api/export" download>{t.exportData}</a></div>
        <div class="line"><div><strong>{t.importFile}</strong><p class="hint">{t.importHint}</p></div><ImportButton /></div>
      </Group>
      <Group title={t.browsers}>
        {sessions.data?.sessions.map((item) => (
          <div class="line" key={item.id}>
            <div><strong>{browserName(item.userAgent)}</strong><p class="hint">{item.current ? t.thisBrowser : fill(t.lastSeen, { when: ago(item.lastSeenAt) })}</p></div>
            {item.current ? null : <Button onClick={() => void task.run(async () => { await api('DELETE', `/account/sessions/${item.id}`); await sessions.reload(); })}>{t.signOut}</Button>}
          </div>
        ))}
      </Group>
      <Button onClick={() => void signOut().catch((error) => tell(errorText(error)))}>{t.signOut}</Button>
      {password ? (
        <Dialog title={user.hasPassword ? t.changePassword : t.setPassword} onClose={() => setPassword(null)}>
          <form onSubmit={(event) => {
            event.preventDefault();
            void passwordTask.run(async () => {
              await api('POST', '/account/password', { ...(user.hasPassword ? { current: password.current } : {}), password: password.next });
              setPassword(null);
              tell(t.passwordChanged);
              await Promise.all([reloadSession(), sessions.reload()]);
            });
          }}>
            {user.hasPassword ? <Field label={t.currentPassword} type="password" autocomplete="current-password" value={password.current} onInput={(current) => setPassword({ ...password, current })} required /> : null}
            <Field label={t.newPassword} type="password" autocomplete="new-password" hint={t.passwordHint} minLength={10} value={password.next} onInput={(next) => setPassword({ ...password, next })} required />
            {passwordTask.error ? <Notice tone="wrong">{passwordTask.error}</Notice> : null}
            <div class="actions"><Button onClick={() => setPassword(null)}>{t.cancel}</Button><Button type="submit" kind="primary" busy={passwordTask.busy}>{t.save}</Button></div>
          </form>
        </Dialog>
      ) : null}
    </>
  );
}

// Instance settings

interface InstanceSettings {
  values: Record<string, string | number | boolean>;
  secrets: Record<string, boolean>;
  locked: Record<string, string>;
  redirectUri: string | null;
}

function settingMessage(error: ApiError): string {
  const range = /whole number from (\d+) to (\d+)/.exec(error.message);
  if (range) return fill(t.settingRange, { min: number(Number(range[1])), max: number(Number(range[2])) });
  const key = Object.keys(t.settingErrors).find((part) => error.message.includes(part));
  return key ? t.settingErrors[key]! : error.message;
}

/** Shared by every settings page: edits wait in a draft until they are saved together. */
function useSettings() {
  const settings = useData(() => api<InstanceSettings>('GET', '/admin/settings'));
  const { reloadSession, reloadLibrary, tell } = useShared();
  const [draft, setDraft] = useState<Record<string, string | number | boolean>>({});
  const [wrong, setWrong] = useState<{ key: string; message: string } | null>(null);
  const task = useTask();
  const values = { ...settings.data?.values, ...draft };
  const set = (key: string, value: string | number | boolean) => {
    setWrong(null);
    setDraft((old) => {
      const { [key]: _, ...rest } = old;
      return settings.data?.values[key] === value || (value === '' && key in (settings.data?.secrets ?? {})) ? rest : { ...rest, [key]: value };
    });
  };
  /** Turns a refused value into a message under its own field. */
  const guard = async (action: () => Promise<unknown>) => {
    try {
      setWrong(null);
      await action();
    } catch (error) {
      if (!(error instanceof ApiError) || !error.setting) throw error;
      setWrong({ key: error.setting, message: settingMessage(error) });
    }
  };
  const save = () => task.run(() => guard(async () => {
    settings.setData(await api<InstanceSettings>('PATCH', '/admin/settings', draft));
    setDraft({});
    tell(t.saved);
    await Promise.all([reloadSession(), reloadLibrary()]);
  }));
  const common = (key: string, hint?: ComponentChildren) => {
    const variable = settings.data?.locked[key];
    return { disabled: !!variable, hint: variable ? fill(t.lockedBy, { variable }) : hint, error: wrong?.key === key ? wrong.message : null };
  };
  return {
    data: settings.data, loadError: settings.error, reload: settings.reload, draft, values, guard, wrong,
    text: (key: string, label: string, hint?: ComponentChildren, type?: string) => {
      const saved = settings.data?.secrets[key];
      return <Field key={key} label={label} type={type} value={String(values[key] ?? '')} onInput={(v) => set(key, v)} autocomplete="off" placeholder={saved ? t.secretSaved : undefined} {...common(key, hint)} />;
    },
    pem: (key: string, label: string, accept: string, hint?: ComponentChildren) => (
      <PemField key={key} label={label} accept={accept} value={String(draft[key] ?? '')} onInput={(v) => set(key, v)} placeholder={settings.data?.secrets[key] ? t.secretSaved : undefined} {...common(key, hint)} />
    ),
    integer: (key: string, label: string, hint?: ComponentChildren) => (
      <Field key={key} label={label} inputMode="numeric" value={String(values[key] ?? '')} onInput={(v) => set(key, /^\d+$/.test(v) ? Number(v) : v)} {...common(key, hint)} />
    ),
    toggle: (key: string, label: string, hint?: ComponentChildren, unavailable = false) => {
      const { error, ...rest } = common(key, hint);
      return <Switch key={key} label={label} checked={values[key] === true} onChange={(v) => set(key, v)} disabled={rest.disabled || unavailable} hint={error ? <span class="wrong">{error}</span> : rest.hint} />;
    },
    choice: (key: string, label: string, options: { value: string; label: string }[]) => {
      const { error: _, ...rest } = common(key);
      return <Select key={key} label={label} value={String(values[key] ?? '')} options={options} onChange={(v) => set(key, v)} {...rest} />;
    },
    bar: Object.keys(draft).length || task.error ? (
      <div class="save-bar">
        {task.error ? <Notice tone="wrong">{task.error}</Notice> : null}
        {wrong ? <p class="hint wrong" role="alert">{wrong.message}</p> : null}
        <Button onClick={() => { setDraft({}); setWrong(null); task.setError(null); }}>{t.cancel}</Button>
        <Button kind="primary" busy={task.busy} onClick={() => void save()}>{t.save}</Button>
      </div>
    ) : null,
  };
}

function Ready({ form, children }: { form: ReturnType<typeof useSettings>; children: () => ComponentChildren }) {
  if (form.loadError && !form.data) return <Failure message={form.loadError} onRetry={() => void form.reload()} />;
  if (!form.data) return <Loading />;
  return <>{children()}{form.bar}</>;
}

interface Status {
  version: string; node: string; databaseBytes: number; snapshots: { name: string; bytes?: number }[];
  provider: { configured: boolean; today: number; month: number; checks: 'running' | 'paused' | 'rejected'; problems: { provider: Provider; reason: 'auth' | 'quota' }[] }; watches: number;
}

function General() {
  const form = useSettings();
  const status = useData(() => api<Status>('GET', '/admin/status'));
  return (
    <Ready form={form}>{() => (
      <>
        <Group>{form.text('instanceName', t.instanceName)}</Group>
        {status.data ? (
          <dl class="facts">
            <div><dt>{t.version}</dt><dd>{status.data.version}</dd></div>
            <div><dt>{t.database}</dt><dd>{bytes(status.data.databaseBytes)}</dd></div>
            <div><dt>{t.snapshots}</dt><dd>{number(status.data.snapshots.length)}</dd></div>
          </dl>
        ) : null}
      </>
    )}</Ready>
  );
}

interface HttpsState {
  port: number; listening: boolean; busy: boolean; error: { code: string; message: string } | null; retryAt: number | null;
  certificate: { names: string[]; issuer: string; expiresAt: number } | null;
}

function Https() {
  const form = useSettings();
  const state = useData(() => api<HttpsState>('GET', '/admin/https'), [form.data]);
  const retry = useTask();
  const busy = state.data?.busy ?? false;
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => void state.reload(), 2000);
    return () => clearInterval(timer);
  }, [busy, state.reload]);
  return (
    <Ready form={form}>{() => {
      const mode = form.values.httpsMode;
      const saved = form.data!.values;
      const address = String(saved.publicUrl);
      const { error, certificate } = state.data ?? {};
      const active = saved.httpsMode !== 'off' && mode === saved.httpsMode ? state.data : null;
      const here = location.protocol === 'https:' && location.origin === address;
      return (
        <>
          <Group>
            {form.text('publicUrl', t.publicUrl, t.publicUrlHint, 'url')}
            {form.choice('httpsMode', t.httpsMode, [{ value: 'off', label: t.httpsOff }, { value: 'automatic', label: t.httpsAutomatic }, { value: 'own', label: t.httpsOwn }])}
          </Group>
          {mode === 'off' ? <p class="note">{t.httpsOffNote}</p> : null}
          {mode === 'automatic' ? (
            <Group title={t.httpsBefore} note={<>{t.httpsTerms} <a href="https://letsencrypt.org/repository/" target="_blank" rel="noreferrer">letsencrypt.org</a></>}>
              <div>{t.httpsNeedsDomain}</div>
              <div>{t.httpsNeedsHttp}</div>
              <div>{fill(t.httpsNeedsPort, { port: String(state.data?.port ?? 3443) })}</div>
            </Group>
          ) : null}
          {mode === 'own' ? (
            <Group note={fill(t.httpsNeedsPort, { port: String(state.data?.port ?? 3443) })}>
              {form.pem('httpsCertificate', t.certificate, '.pem,.crt,.cer', t.certificateHint)}
              {form.pem('httpsPrivateKey', t.privateKey, '.pem,.key', location.protocol === 'http:' && !/^(?:localhost|127\.)/.test(location.hostname) ? t.privateKeyPlain : t.privateKeyHint)}
            </Group>
          ) : null}
          {active ? (
            <Group title={t.httpsState}>
              <div class="block">
                {busy ? <Notice tone="info">{t.httpsBusy}</Notice>
                  : error ? <Notice tone="wrong">{t.httpsErrors[error.code] ?? t.httpsErrors.https_failed} <small>{error.message}</small></Notice>
                  : active.listening ? <Notice tone="good">{here ? t.httpsWorks : t.httpsReady}</Notice> : null}
                {retry.error ? <Notice tone="wrong">{retry.error}</Notice> : null}
                {error && !busy && active.retryAt ? <p class="hint">{fill(t.httpsRetryAt, { when: moment(active.retryAt) })}</p> : null}
                {!busy && saved.httpsMode === 'automatic' && (error || !active.listening) ? <Button busy={retry.busy} onClick={() => void retry.run(() => api('POST', '/admin/https/retry', {})).then(() => state.reload())}>{t.retry}</Button> : null}
                {active.listening && !here ? <a class="button plain" href={`${address}/settings/https`}>{fill(t.httpsOpen, { address: address.replace('https://', '') })}</a> : null}
              </div>
              {certificate ? (
                <dl class="facts">
                  <div><dt>{t.certificateFor}</dt><dd>{certificate.names.join(', ')}</dd></div>
                  <div><dt>{t.certificateBy}</dt><dd>{certificate.issuer}</dd></div>
                  <div><dt>{t.certificateUntil}</dt><dd class={certificate.expiresAt < Date.now() + 14 * 86_400_000 ? 'wrong' : undefined}>{new Date(certificate.expiresAt).toLocaleDateString(language, { dateStyle: 'medium' })}</dd></div>
                </dl>
              ) : null}
              {form.toggle('httpsRedirect', t.httpsRedirect, here ? t.httpsRedirectHint : t.httpsRedirectLater, !here && saved.httpsRedirect !== true)}
            </Group>
          ) : null}
        </>
      );
    }}</Ready>
  );
}

function SignIn() {
  const form = useSettings();
  const test = useTask();
  const [passed, setPassed] = useState(false);
  useEffect(() => setPassed(false), [form.draft]);
  return (
    <Ready form={form}>{() => (
      <>
        <Group>{form.toggle('passwordLogin', t.passwordLogin)}</Group>
        <Group title={t.oidc}>
          {form.toggle('oidcEnabled', t.oidcEnabled)}
          {form.text('oidcIssuer', t.issuer, t.issuerHint, 'url')}
          {form.text('oidcClientId', t.clientId)}
          {form.text('oidcClientSecret', t.clientSecret, undefined, 'password')}
          {form.text('oidcLabel', t.buttonLabel, t.buttonLabelHint)}
          {form.data!.redirectUri ? <div class="field"><label>{t.redirectUri}</label><Copyable value={form.data!.redirectUri} label={t.redirectUri} /></div> : null}
          <div class="block">
            {test.error ? <Notice tone="wrong">{test.error}</Notice> : passed ? <Notice tone="good">{t.testOk}</Notice> : null}
            <Button busy={test.busy} onClick={() => void test.run(() => form.guard(async () => {
              const { oidcEnabled: _, passwordLogin: __, ...values } = form.draft;
              await api('POST', '/admin/oidc/test', values);
              setPassed(true);
            }))}>{t.testConnection}</Button>
          </div>
        </Group>
        <Group title={t.people}>
          {form.toggle('oidcAutoCreate', t.autoCreate, t.autoCreateHint)}
          {form.text('oidcAllowedGroups', t.allowedGroups, t.allowedGroupsHint)}
          {form.text('oidcAdminGroup', t.adminGroup, t.adminGroupHint)}
        </Group>
        <Group title={t.advanced}>
          {form.text('oidcGroupsClaim', t.groupsClaim)}
          {form.text('oidcScopes', t.scopes)}
          {form.choice('oidcTokenAuth', t.tokenAuth, [{ value: 'basic', label: t.tokenAuthBasic }, { value: 'post', label: t.tokenAuthPost }])}
        </Group>
      </>
    )}</Ready>
  );
}

const PROVIDERS = [
  { value: 'aerodatabox', label: 'AeroDataBox' },
  { value: 'flightaware', label: 'FlightAware' },
  { value: 'airlabs', label: 'AirLabs' },
] as const;
type Provider = (typeof PROVIDERS)[number]['value'];
const providerLabel = (id: Provider) => PROVIDERS.find((provider) => provider.value === id)!.label;

function FlightData() {
  const form = useSettings();
  const status = useData(() => api<Status>('GET', '/admin/status'), [form.data]);
  const provider = status.data?.provider;
  const selected = String(form.values.statusProvider ?? 'aerodatabox') as Provider;
  const fallback = form.values.statusFallback === true;
  const others = PROVIDERS.filter((other) => other.value !== selected);
  return (
    <Ready form={form}>{() => (
      <>
        <p class="lead">{t.providerIntro}</p>
        {provider ? (
          <Notice tone={!provider.configured ? 'info' : provider.checks === 'running' ? 'good' : 'wrong'}>
            {provider.configured ? `${t.checks[provider.checks]}. ${fill(t.callsUsed, { today: number(provider.today), month: number(provider.month) })}. ${count(t.watchedFlights, status.data!.watches)}.` : t.notConfigured}
          </Notice>
        ) : null}
        {provider?.problems.map((problem) => (
          <Notice key={problem.provider} tone="wrong">{fill(t.providerProblems[problem.reason], { name: providerLabel(problem.provider) })}</Notice>
        ))}
        <Group title={t.provider}>
          {form.choice('statusProvider', t.providerSelect, [...PROVIDERS])}
          <ProviderKey key={selected} provider={selected} form={form} onTested={() => void status.reload()} />
          {form.toggle('statusFallback', t.statusFallback, t.statusFallbackHint)}
        </Group>
        {fallback ? others.map(({ value, label }) => (
          <Group key={value} title={label}><ProviderKey provider={value} form={form} onTested={() => void status.reload()} /></Group>
        )) : null}
        <Group note={t.zeroNoLimit}>{form.integer('providerMonthlyCalls', t.monthlyCalls)}{form.integer('providerDailyCallsPerUser', t.dailyCalls)}</Group>
        <Group>{form.integer('watchLimitPerDevice', t.perDevice)}{form.integer('watchLimitTotal', t.perInstance)}</Group>
      </>
    )}</Ready>
  );
}

/** Key of one provider, with a test of the saved one. */
function ProviderKey({ provider, form, onTested }: { provider: Provider; form: ReturnType<typeof useSettings>; onTested: () => void }) {
  const test = useTask();
  const [passed, setPassed] = useState(false);
  const [tested, setTested] = useState<unknown>(null);
  const keyName = `${provider}Key`;
  const changed = [keyName, 'statusProvider', 'statusFallback', ...(provider === 'aerodatabox' ? ['aerodataboxGateway'] : [])];
  const keyIsReady = !!form.data?.secrets[keyName] && !changed.some((key) => key in form.draft);
  // A result only speaks for the saved settings it was run with: each save replaces them.
  const showResult = keyIsReady && tested === form.data;
  return (
    <>
      {provider === 'flightaware' ? <p class="hint">{t.flightAwareLicenseHint}</p> : null}
      {provider === 'airlabs' ? <p class="hint">{t.airlabsHint}</p> : null}
      {form.text(keyName, t.apiKey, undefined, 'password')}
      {provider === 'aerodatabox' ? form.choice('aerodataboxGateway', t.gateway, [{ value: 'rapidapi', label: 'RapidAPI' }, { value: 'apimarket', label: 'API.Market' }, { value: 'direct', label: 'AeroDataBox' }]) : null}
      <div class="line">
        <div><strong>{t.testKey}</strong><p class="hint">{!showResult ? t.testKeyHint : test.error ? <span class="wrong">{test.error}</span> : passed ? t.keyWorks : t.testKeyHint}</p></div>
        <Button busy={test.busy} disabled={!keyIsReady} onClick={() => {
          setPassed(false);
          setTested(form.data);
          void test.run(async () => { await api('POST', '/admin/provider/test', { provider }); setPassed(true); }).then(onTested);
        }}>{t.testKey}</Button>
      </div>
    </>
  );
}

function Backup() {
  const form = useSettings();
  return (
    <Ready form={form}>{() => (
      <>
        <Group>{form.toggle('backupEnabled', t.backupOn)}{form.integer('backupQuotaMb', t.quota, t.zeroNoLimit)}{form.integer('trashDays', t.trashDays)}</Group>
        <Group note={t.snapshotHint}>{form.integer('snapshotKeep', t.snapshotKeep)}</Group>
      </>
    )}</Ready>
  );
}

interface Person extends User { disabled: boolean; lastSeenAt?: number | null; flights: number; tracks: number; bytes: number; devices: number }

function People() {
  const { session, reloadSession } = useShared();
  const people = useData(() => api<{ users: Person[] }>('GET', '/admin/users'));
  const task = useTask();
  const [adding, setAdding] = useState(false);
  const [leaving, setLeaving] = useState<Person | null>(null);
  const [secret, setSecret] = useState<{ email: string; password: string } | null>(null);
  const change = (person: Person, patch: object) => void task.run(async () => {
    await api('PATCH', `/admin/users/${person.id}`, patch);
    await people.reload();
    if (person.id === session.user.id) await reloadSession();
  });
  if (people.error && !people.data) return <Failure message={people.error} onRetry={() => void people.reload()} />;
  if (!people.data) return <Loading />;
  return (
    <>
      {task.error ? <Notice tone="wrong">{task.error}</Notice> : null}
      <Group>
        {people.data.users.map((person) => {
          const me = person.id === session.user.id;
          return (
            <div class="line person" key={person.id}>
              <div>
                <strong>{person.name}</strong> <span class="tag">{person.disabled ? t.disabled : t[person.role]}</span>
                <p class="hint">{person.email}</p>
                <p class="hint">{count(t.flightCount, person.flights)}, {bytes(person.bytes)}</p>
              </div>
              {me ? <span class="hint">{t.you}</span> : (
                <div class="line-actions">
                  <Button disabled={task.busy} onClick={() => change(person, { role: person.role === 'admin' ? 'member' : 'admin' })}>{person.role === 'admin' ? t.makeMember : t.makeAdmin}</Button>
                  <Button disabled={task.busy} onClick={() => void task.run(async () => setSecret({ email: person.email, ...(await api<{ password: string }>('POST', `/admin/users/${person.id}/password`, {})) }))}>{t.resetPassword}</Button>
                  <Button disabled={task.busy} onClick={() => change(person, { disabled: !person.disabled })}>{person.disabled ? t.enable : t.disable}</Button>
                  <Button kind="danger" onClick={() => setLeaving(person)}>{t.deletePerson}</Button>
                </div>
              )}
            </div>
          );
        })}
      </Group>
      <Button kind="primary" onClick={() => setAdding(true)}>{t.addPerson}</Button>
      {adding ? <AddPerson onClose={() => setAdding(false)} onAdded={async (email, password) => { setAdding(false); if (password) setSecret({ email, password }); await people.reload(); }} /> : null}
      {leaving ? (
        <Confirm title={fill(t.deletePersonTitle, { name: leaving.name })} body={t.deletePersonBody} action={t.deletePerson} onClose={() => setLeaving(null)}
          onConfirm={async () => { await api('DELETE', `/admin/users/${leaving.id}`); await people.reload(); }} />
      ) : null}
      {secret ? (
        <Dialog title={t.password} onClose={() => setSecret(null)}>
          <p>{fill(t.passwordOnce, { email: secret.email })}</p>
          <Copyable value={secret.password} label={t.password} />
          <div class="actions"><Button kind="primary" onClick={() => setSecret(null)}>{t.close}</Button></div>
        </Dialog>
      ) : null}
    </>
  );
}

function AddPerson({ onClose, onAdded }: { onClose: () => void; onAdded: (email: string, password: string | null) => Promise<void> }) {
  const { session } = useShared();
  const [form, setForm] = useState({ name: '', email: '', role: 'member' as 'member' | 'admin', withPassword: session.passwordLogin });
  const task = useTask();
  return (
    <Dialog title={t.addPerson} onClose={onClose}>
      <form onSubmit={(event) => {
        event.preventDefault();
        void task.run(async () => onAdded(form.email, (await api<{ password: string | null }>('POST', '/admin/users', form)).password));
      }}>
        <Field label={t.name} value={form.name} onInput={(name) => setForm({ ...form, name })} autocomplete="off" />
        <Field label={t.email} type="email" value={form.email} onInput={(email) => setForm({ ...form, email })} autocomplete="off" required />
        <Select label={t.role} value={form.role} options={[{ value: 'member', label: t.member }, { value: 'admin', label: t.admin }]} onChange={(role) => setForm({ ...form, role })} />
        <Switch label={t.withPassword} hint={t.withPasswordHint} checked={form.withPassword} onChange={(withPassword) => setForm({ ...form, withPassword })} />
        {task.error ? <Notice tone="wrong">{task.error}</Notice> : null}
        <div class="actions"><Button onClick={onClose}>{t.cancel}</Button><Button type="submit" kind="primary" busy={task.busy}>{t.add}</Button></div>
      </form>
    </Dialog>
  );
}

function Activity() {
  const events = useData(() => api<{ events: { id: number; at: number; kind: string; user: string | null; detail: string; ip: string }[] }>('GET', '/admin/events'));
  if (events.error && !events.data) return <Failure message={events.error} onRetry={() => void events.reload()} />;
  if (!events.data) return <Loading />;
  if (!events.data.events.length) return <p class="nothing">{t.noActivity}</p>;
  return (
    <Group>
      {events.data.events.map((event) => (
        <div class="line" key={event.id}>
          <div><strong>{t.events[event.kind] ?? event.kind}</strong><p class="hint">{[event.user, event.detail && (t.errors[event.detail] ?? event.detail)].filter(Boolean).join(', ')}</p></div>
          <p class="hint event-time">{moment(event.at)}<br />{event.ip}</p>
        </div>
      ))}
    </Group>
  );
}
