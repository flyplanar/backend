import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { api, type Session } from '../api.ts';
import { fill, t } from '../i18n.ts';
import { navigate } from '../router.ts';
import { Button, Field, Notice, useTask } from '../ui.tsx';

/** The route of the Planar icon, drawn once when the page opens. */
function Doorway({ title, children }: { title: string; children: ComponentChildren }) {
  return (
    <main class="entry">
      <svg class="entry-art" viewBox="0 0 400 400" aria-hidden="true">
        <defs>
          <linearGradient id="flown" x1="0" y1="1" x2="1" y2="0.2">
            <stop offset="0" stop-color="#FF9A3C" /><stop offset="0.5" stop-color="#FF5F6D" /><stop offset="1" stop-color="#18C8E8" />
          </linearGradient>
        </defs>
        <g class="entry-globe" fill="none">
          <circle cx="200" cy="200" r="180" /><ellipse cx="200" cy="200" rx="180" ry="50" /><ellipse cx="200" cy="200" rx="180" ry="105" />
          <ellipse cx="200" cy="200" rx="95" ry="180" />
        </g>
        <path class="entry-route" d="M52 303C70 150 210 20 352 105" fill="none" stroke="url(#flown)" stroke-width="13" stroke-linecap="round" pathLength="1" />
      </svg>
      <div class="entry-panel">
        <h1>{title}</h1>
        {children}
      </div>
    </main>
  );
}

export function Login({ session, query, onDone }: { session: Session; query: URLSearchParams; onDone: () => Promise<void> }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const task = useTask();
  const returnTo = query.get('returnTo') ?? '/';
  const code = query.get('error');
  const problem = task.error ?? (code ? (t.errors[code] ?? t.errors.oidc_failed) : null);
  return (
    <Doorway title={t.signInTitle}>
      {problem ? <Notice tone="wrong">{problem}</Notice> : null}
      {session.oidc ? (
        <a class="button primary wide" href={`/api/oidc/start?returnTo=${encodeURIComponent(returnTo)}`}>
          {fill(t.signInWith, { label: session.oidc.label || t.singleSignOn })}
        </a>
      ) : null}
      {session.oidc && session.passwordLogin ? <p class="or">{t.orPassword}</p> : null}
      {session.passwordLogin ? (
        <form onSubmit={(event) => {
          event.preventDefault();
          void task.run(() => api('POST', '/login', { email, password })).then((ok) => { if (ok) return onDone(); });
        }}>
          <Field label={t.email} type="email" autocomplete="username" value={email} onInput={setEmail} required />
          <Field label={t.password} type="password" autocomplete="current-password" value={password} onInput={setPassword} required />
          <Button type="submit" kind={session.oidc ? 'plain' : 'primary'} class="wide" busy={task.busy}>{t.signIn}</Button>
        </form>
      ) : null}
    </Doorway>
  );
}

export function Setup({ onDone }: { onDone: () => Promise<void> }) {
  const [form, setForm] = useState({ code: '', name: '', email: '', password: '', publicUrl: location.origin });
  const task = useTask();
  const set = (key: keyof typeof form) => (value: string) => setForm((old) => ({ ...old, [key]: value }));
  return (
    <Doorway title={t.setupTitle}>
      <p class="lead">{t.setupBody}</p>
      <form onSubmit={(event) => {
        event.preventDefault();
        void task.run(() => api('POST', '/setup', form)).then((ok) => { if (ok) return onDone(); });
      }}>
        <Field label={t.setupCode} value={form.code} onInput={set('code')} autocomplete="one-time-code" required />
        <Field label={t.yourName} value={form.name} onInput={set('name')} autocomplete="name" required />
        <Field label={t.email} type="email" value={form.email} onInput={set('email')} autocomplete="username" required />
        <Field label={t.password} type="password" value={form.password} onInput={set('password')} autocomplete="new-password" hint={t.passwordHint} minLength={10} required />
        <Field label={t.publicUrl} type="url" value={form.publicUrl} onInput={set('publicUrl')} hint={t.publicUrlHint} required />
        {task.error ? <Notice tone="wrong">{task.error}</Notice> : null}
        <Button type="submit" kind="primary" class="wide" busy={task.busy}>{t.createAccount}</Button>
      </form>
    </Doorway>
  );
}

export function Connect({ session, query }: { session: Session; query: URLSearchParams }) {
  const task = useTask();
  const [location_, setLocation] = useState<string | null>(null);
  const device = (query.get('device') ?? '').slice(0, 80);
  const request = {
    redirectUri: query.get('redirect_uri') ?? '', state: query.get('state') ?? '', codeChallenge: query.get('code_challenge') ?? '', device,
  };
  const valid = request.redirectUri === 'planar://instance' && /^[A-Za-z0-9._~-]{16,256}$/.test(request.state) && /^[A-Za-z0-9_-]{43}$/.test(request.codeChallenge)
    && (query.get('code_challenge_method') ?? 'S256') === 'S256';
  if (!valid) {
    return (
      <Doorway title={t.connectInvalid}>
        <p class="lead">{t.connectInvalidBody}</p>
        <a class="button plain wide" href="/">{t.allFlights}</a>
      </Doorway>
    );
  }
  if (location_) {
    return (
      <Doorway title={t.connectDone}>
        <p class="lead">{t.connectDoneBody}</p>
        <a class="button primary wide" href={location_} target="_self">{t.openPlanar}</a>
      </Doorway>
    );
  }
  return (
    <Doorway title={fill(t.connectTitle, { device: device || t.thisPhone })}>
      <p class="lead">{fill(t.connectBody, { email: session.user!.email })}</p>
      {task.error ? <Notice tone="wrong">{task.error}</Notice> : null}
      <Button kind="primary" class="wide" busy={task.busy} onClick={() => void task.run(async () => {
        const answer = await api<{ location: string }>('POST', '/connect', request);
        setLocation(answer.location);
        location.href = answer.location;
      })}>{t.connectAllow}</Button>
      <Button class="wide" onClick={() => {
        location.href = `planar://instance?${new URLSearchParams({ error: 'access_denied', state: request.state })}`;
        setTimeout(() => navigate('/', true), 800);
      }}>{t.connectDeny}</Button>
    </Doorway>
  );
}
