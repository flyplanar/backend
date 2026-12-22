import '@fontsource/b612/latin-400.css';
import '@fontsource/b612/latin-700.css';
import './styles.css';
import { render } from 'preact';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { api, session as apiSession, type Library, type Session, type User } from './api.ts';
import { language, setLanguage, t } from './i18n.ts';
import { Atlas } from './pages/atlas.tsx';
import { Connect, Login, Setup } from './pages/enter.tsx';
import { Phones } from './pages/phones.tsx';
import { Settings } from './pages/settings.tsx';
import { Statistics } from './pages/statistics.tsx';
import { Trash } from './pages/trash.tsx';
import { navigate, onLinkClick, useLocation } from './router.ts';
import { SharedContext, type Shared } from './store.ts';
import { buildTrips } from './trips.ts';
import { errorText, Failure, Icon, Loading, useData } from './ui.tsx';

function App() {
  const { path, query } = useLocation();
  const session = useData(() => api<Session>('GET', '/session'));
  const [, setLanguageTurn] = useState(language);
  const changeLanguage = (next: 'en' | 'fr') => { setLanguage(next); setLanguageTurn(next); };

  useEffect(() => {
    document.addEventListener('click', onLinkClick);
    return () => document.removeEventListener('click', onLinkClick);
  }, []);
  useEffect(() => {
    apiSession.onSignedOut = () => void session.reload();
  }, [session.reload]);

  const state = session.data;
  // One place decides which door is open, so a page never has to check.
  const here = path + (query.size ? `?${query}` : '');
  const door = !state ? null : state.setupRequired ? '/setup' : !state.user ? (path === '/login' ? null : `/login${here === '/' ? '' : `?returnTo=${encodeURIComponent(here)}`}`)
    : path === '/setup' || path === '/login' ? safeReturn(query.get('returnTo')) : null;
  useEffect(() => {
    if (door && door !== here) navigate(door, true);
  }, [door, here]);
  useEffect(() => {
    document.title = state?.instanceName ?? 'Planar';
  }, [state?.instanceName]);

  if (session.error && !state) return <main class="entry"><Failure message={session.error} onRetry={() => void session.reload()} /></main>;
  if (!state || (door && door !== here)) return <Loading />;
  if (state.setupRequired) return <Setup onDone={session.reload} />;
  if (!state.user) return <Login session={state} query={query} onDone={session.reload} />;
  if (path === '/connect') return <Connect session={state} query={query} />;
  return <SignedIn key={state.user.id} session={state as Session & { user: User }} reloadSession={session.reload} changeLanguage={changeLanguage} path={path} query={query} />;
}

const safeReturn = (value: string | null) => (value && /^\/(?![/\\])/.test(value) && !value.startsWith('/login') ? value : '/');

function SignedIn({ session, reloadSession, changeLanguage, path, query }: Pick<Shared, 'session' | 'reloadSession' | 'changeLanguage'> & { path: string; query: URLSearchParams }) {
  const library = useData(() => api<Library>('GET', '/library'));
  const built = useMemo(() => (library.data ? buildTrips(library.data) : null), [library.data]);
  const [message, setMessage] = useState<{ text: string; undo?: () => Promise<unknown> } | null>(null);
  const timer = useRef(0);
  const tell = useCallback((text: string, undo?: () => Promise<unknown>) => {
    clearTimeout(timer.current);
    setMessage({ text, undo });
    timer.current = window.setTimeout(() => setMessage(null), undo ? 8000 : 4000);
  }, []);
  // A phone may have saved something while this tab was in the background.
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === 'visible') void library.reload(); };
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, [library.reload]);

  if (library.error && !library.data) return <main class="entry"><Failure message={library.error} onRetry={() => void library.reload()} /></main>;
  if (!library.data || !built) return <Loading />;

  const shared: Shared = {
    session, reloadSession, changeLanguage, tell, library: library.data, ...built, reloadLibrary: library.reload,
    signOut: async () => {
      await api('POST', '/logout');
      navigate('/', true);
      await reloadSession();
    },
  };
  const section = path.split('/')[1] ?? '';
  const atlas = section === '' || section === 'flights' || section === 'tracks';
  const page = atlas ? <Atlas path={path} /> : section === 'statistics' ? <Statistics /> : section === 'phones' ? <Phones />
    : section === 'trash' ? <Trash /> : <Settings path={path} query={query} />;
  const links = [
    ['/', 'flights', t.flights, atlas], ['/statistics', 'statistics', t.statistics, section === 'statistics'],
    ['/phones', 'phones', t.phones, section === 'phones'], ['/account', 'settings', t.settings, section === 'account' || section === 'settings'],
  ] as const;
  return (
    <SharedContext.Provider value={shared}>
      <div class={atlas ? 'shell atlas-shell' : 'shell'}>
        <header class="bar">
          <a href="/" class="brand"><img src="/icon-64.png" alt="" width="28" height="28" />{session.instanceName}</a>
          <nav>
            {links.map(([href, icon, label, current]) => (
              <a key={href} href={href} aria-current={current ? 'page' : undefined}><Icon name={icon} /><span>{label}</span></a>
            ))}
          </nav>
        </header>
        {page}
      </div>
      {message ? (
        <div class="toast" role="status">
          <span>{message.text}</span>
          {message.undo ? (
            <button type="button" onClick={() => {
              const undo = message.undo!;
              setMessage(null);
              undo().catch((error) => tell(errorText(error)));
            }}>{t.undo}</button>
          ) : null}
        </div>
      ) : null}
    </SharedContext.Provider>
  );
}

render(<App />, document.getElementById('app')!);
