import { Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AccountError, SESSION_MAX_MS, type User } from '../accounts.ts';
import { checkFlight, checkTrack, type FlightData, type Points } from '../backup.ts';
import { enforce, HttpError, OIDC_COOKIE, reserveTransfer, TRACK_READ, SESSION_COOKIE, setCookie, type Context } from '../context.ts';
import { safeEqual, sha256 } from '../crypto.ts';
import { OidcError, safeReturnPath } from '../oidc.ts';
import { adminRoutes } from './admin.ts';
import { APP_REDIRECT } from './app.ts';

const IMPORT_LIMIT = 64 * 1024 * 1024;
const EXPORT_FORMAT = 1;

const text = (maxLength: number, minLength = 1) => ({ type: 'string', minLength, maxLength }) as const;
const body = (properties: Record<string, unknown>, required = Object.keys(properties)) =>
  ({ body: { type: 'object', additionalProperties: false, required, properties } });
const idList = { type: 'array', maxItems: 50_000, items: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,64}$' } } as const;
const recordIds = body({ flights: idList, tracks: idList });

/** Column names of the backup and of the app's data export, which uses the names of its model. */
const EXPORT_NAMES = {
  t: 't', lat: 'lat', lon: 'lon', alt_gnss_m: 'altGnssM', ground_speed_mps: 'groundSpeedMps', track_deg: 'trackDeg',
  vertical_speed_mps: 'verticalSpeedMps', pressure_hpa: 'pressureHpa', h_accuracy_m: 'horizontalAccuracyM', source: 'source', phase: 'phase',
} as const;

export const publicUser = (user: User) => ({
  id: user.id, email: user.email, name: user.name, role: user.role, hasPassword: user.hasPassword, oidcLinked: user.oidcLinked,
});

export async function requireSession(request: FastifyRequest): Promise<void> {
  if (!request.user) throw new HttpError(401, 'signed_out', 'Sign in to continue');
}

/** Routes of the web interface: a cookie session, and same-origin requests only for changes. */
export function webRoutes(ctx: Context) {
  const passwordLogin = () => ctx.settings.get('passwordLogin') || ctx.config.forcePasswordLogin;
  const signIn = (request: FastifyRequest, reply: FastifyReply, user: User, method: 'password' | 'oidc' | 'setup') => {
    const token = ctx.accounts.createSession(user.id, method, request.headers['user-agent'] ?? '');
    setCookie(ctx, request, reply, SESSION_COOKIE, token, '/', SESSION_MAX_MS / 1000);
  };

  return async (app: FastifyInstance) => {
    app.addHook('onRequest', async (request) => {
      const token = request.cookies[SESSION_COOKIE];
      request.sessionToken = token ?? null;
      request.user = token ? ctx.accounts.sessionUser(token) : null;
      if (request.method === 'GET' || request.method === 'HEAD') {
        if (request.user) enforce(ctx.limits.read, request.user.id);
        return;
      }
      // Another site cannot add this header without a CORS approval, which is never given.
      if (request.headers['x-planar-web'] !== '1' || !isSameOrigin(ctx, request)) {
        throw new HttpError(403, 'cross_site', 'This request must come from the Planar web interface');
      }
      enforce(ctx.limits.web, request.user?.id ?? request.ip);
    });

    app.get('/session', async (request) => ({
      user: request.user && publicUser(request.user),
      setupRequired: ctx.accounts.count() === 0,
      instanceName: ctx.settings.get('instanceName'),
      passwordLogin: passwordLogin(),
      oidc: ctx.oidc.enabled ? { label: ctx.settings.get('oidcLabel') } : null,
      version: ctx.version,
    }));

    // Signing in

    app.post<{ Body: { code: string; email: string; name: string; password: string; publicUrl: string } }>('/setup', {
      schema: body({ code: text(100), email: text(254), name: text(80), password: text(200), publicUrl: text(300) }),
    }, async (request, reply) => {
      enforce(ctx.limits.signInAddress, request.ip);
      // The code has 58 bits: a limit shared by everyone would only help someone keep the owner out.
      if (ctx.accounts.count() > 0) throw new AccountError('already_set_up', 'This instance is already set up', 409);
      const clean = (code: string) => code.toUpperCase().replace(/[\s-]/g, '');
      if (!safeEqual(clean(request.body.code), clean(ctx.setupCode))) throw new HttpError(403, 'wrong_setup_code', 'The setup code does not match the one in the server log');
      const address = { publicUrl: request.body.publicUrl };
      if (address.publicUrl !== ctx.settings.get('publicUrl')) ctx.settings.preview(address);
      const user = await ctx.accounts.createFirstAdmin(request.body);
      ctx.settings.update(address);
      ctx.accounts.record('setup', { userId: user.id, ip: request.ip });
      signIn(request, reply, user, 'setup');
      return { user: publicUser(user) };
    });

    app.post<{ Body: { email: string; password: string } }>('/login', {
      schema: body({ email: text(254), password: text(200) }),
    }, async (request, reply) => {
      if (!passwordLogin()) throw new HttpError(403, 'password_login_disabled', 'Password sign-in is turned off on this instance');
      const email = request.body.email.trim().toLowerCase();
      const pair = `${email}|${request.ip}`;
      // Counted before the password is checked, so parallel guesses cannot slip through.
      enforce(ctx.limits.signInAddress, request.ip);
      enforce(ctx.limits.signInPair, pair);
      // Slows down guesses spread over many addresses, without locking out the owner's usual one.
      const known = ctx.accounts.hasSignedInFrom(email, request.ip);
      if (!known) enforce(ctx.limits.signInAccount, email);
      const user = await ctx.accounts.signInWithPassword(email, request.body.password, known);
      if (!user) {
        ctx.accounts.record('login_failed', { detail: email, ip: request.ip });
        throw new HttpError(401, 'wrong_credentials', 'Wrong email or password');
      }
      ctx.limits.signInPair.reset(pair);
      ctx.accounts.record('login', { userId: user.id, ip: request.ip });
      signIn(request, reply, user, 'password');
      return { user: publicUser(user) };
    });

    app.post('/logout', async (request, reply) => {
      if (request.sessionToken) ctx.accounts.removeSession(request.sessionToken);
      reply.clearCookie(SESSION_COOKIE, { path: '/' });
      return reply.code(204).send();
    });

    app.get<{ Querystring: { returnTo?: string; link?: string } }>('/oidc/start', async (request, reply) => {
      const link = request.query.link === '1';
      try {
        enforce(ctx.limits.signInAddress, request.ip);
        if (!ctx.oidc.enabled) throw new OidcError('oidc_disabled', 'Single sign-on is not configured');
        // Starting a link from another site would attach someone else's identity: refuse it.
        if (link && (!request.user || (request.headers['sec-fetch-site'] ?? 'same-origin') !== 'same-origin')) {
          throw new OidcError('oidc_failed', 'Start again from Account');
        }
        const flow = await ctx.oidc.start(link ? '/account' : safeReturnPath(request.query.returnTo), link ? request.user!.id : null);
        setCookie(ctx, request, reply, OIDC_COOKIE, flow.cookie, '/api/oidc', flow.maxAgeSeconds);
        return reply.redirect(flow.location, 303);
      } catch (error) {
        return reply.redirect(errorPage(link, error, safeReturnPath(request.query.returnTo)), 303);
      }
    });

    app.get('/oidc/callback', async (request, reply) => {
      reply.clearCookie(OIDC_COOKIE, { path: '/api/oidc' });
      const started = ctx.oidc.flow(request.cookies[OIDC_COOKIE]);
      const link = Boolean(started?.linkUserId);
      try {
        enforce(ctx.limits.signInAddress, request.ip);
        if (!ctx.oidc.enabled) throw new OidcError('oidc_disabled', 'Single sign-on is not configured');
        const at = request.url.indexOf('?');
        const result = await ctx.oidc.finish(request.cookies[OIDC_COOKIE], at < 0 ? '' : request.url.slice(at));
        if (link) {
          if (request.user?.id !== result.linkUserId) throw new OidcError('oidc_expired', 'Sign in again, then link single sign-on');
          ctx.accounts.linkOidc(result.linkUserId!, result.identity);
          ctx.accounts.record('oidc_linked', { userId: result.linkUserId, ip: request.ip });
          return reply.redirect('/account?linked=1', 303);
        }
        const user = ctx.accounts.signInWithOidc(result.identity, ctx.settings.get('oidcAutoCreate'));
        ctx.accounts.record('oidc_login', { userId: user.id, ip: request.ip });
        signIn(request, reply, user, 'oidc');
        return reply.redirect(result.returnTo, 303);
      } catch (error) {
        ctx.accounts.record('oidc_failed', { detail: errorCode(error), ip: request.ip });
        return reply.redirect(errorPage(link, error, started?.returnTo), 303);
      }
    });

    await app.register(async (signedIn) => {
      signedIn.addHook('onRequest', requireSession);
      await signedIn.register(accountRoutes(ctx));
      await signedIn.register(libraryRoutes(ctx));
    });
    await app.register(adminRoutes(ctx), { prefix: '/admin' });
  };
}

function isSameOrigin(ctx: Context, request: FastifyRequest): boolean {
  const site = request.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin') return false;
  const origin = request.headers.origin;
  if (!origin) return site === 'same-origin';
  if (origin === ctx.settings.get('publicUrl')) return true;
  try {
    return new URL(origin).host === request.headers.host;
  } catch {
    return false;
  }
}

const errorCode = (error: unknown) =>
  error instanceof OidcError || error instanceof AccountError || error instanceof HttpError ? error.code : 'oidc_failed';
/** Keeps the destination: someone connecting a phone can try again, or sign in another way. */
const errorPage = (link: boolean, error: unknown, returnTo = '/') =>
  `${link ? '/account' : '/login'}?error=${encodeURIComponent(errorCode(error))}${link || returnTo === '/' ? '' : `&returnTo=${encodeURIComponent(returnTo)}`}`;

function accountRoutes(ctx: Context) {
  return async (app: FastifyInstance) => {
    app.patch<{ Body: { name: string } }>('/account', { schema: body({ name: text(80) }) }, async (request) =>
      ({ user: publicUser(ctx.accounts.update(request.user!.id, { name: request.body.name })) }));

    app.post<{ Body: { current?: string; password: string } }>('/account/password', {
      schema: body({ current: text(200, 0), password: text(200) }, ['password']),
    }, async (request, reply) => {
      const user = request.user!;
      enforce(ctx.limits.signInPair, `password|${user.id}`);
      if (user.hasPassword && !(await ctx.accounts.passwordMatches(user.id, request.body.current ?? ''))) {
        throw new HttpError(403, 'wrong_password', 'The current password is wrong');
      }
      await ctx.accounts.setPassword(user.id, request.body.password, request.sessionToken!);
      ctx.accounts.record('password_changed', { userId: user.id, ip: request.ip });
      return reply.code(204).send();
    });

    app.delete('/account/oidc', async (request, reply) => {
      if (!ctx.settings.get('passwordLogin')) throw new HttpError(409, 'password_login_disabled', 'Single sign-on is the only way in on this instance');
      ctx.accounts.unlinkOidc(request.user!.id);
      ctx.accounts.record('oidc_unlinked', { userId: request.user!.id, ip: request.ip });
      return reply.code(204).send();
    });

    app.get('/account/sessions', async (request) => ({ sessions: ctx.accounts.listSessions(request.user!.id, request.sessionToken!) }));

    app.delete<{ Params: { id: string } }>('/account/sessions/:id', async (request, reply) => {
      ctx.accounts.removeSessionById(request.user!.id, request.params.id);
      return reply.code(204).send();
    });

    app.get('/devices', async (request) => ({ devices: ctx.accounts.listDevices(request.user!.id) }));

    app.post<{ Body: { name: string } }>('/devices', { schema: body({ name: text(80) }) }, async (request) => {
      const { device, token } = ctx.accounts.createDevice(request.user!.id, request.body.name);
      ctx.accounts.record('device_connected', { userId: request.user!.id, detail: device.name, ip: request.ip });
      return { device, token };
    });

    app.delete<{ Params: { id: string } }>('/devices/:id', async (request, reply) => {
      if (ctx.accounts.removeDevice(request.user!.id, request.params.id)) {
        ctx.accounts.record('device_removed', { userId: request.user!.id, ip: request.ip });
      }
      return reply.code(204).send();
    });

    /** Approval of a phone that opened /connect. The answer only ever goes to the Planar app. */
    app.post<{ Body: { redirectUri: string; state: string; codeChallenge: string; device: string } }>('/connect', {
      schema: body({
        redirectUri: { type: 'string', const: APP_REDIRECT },
        state: { type: 'string', pattern: '^[A-Za-z0-9._~-]{16,256}$' },
        codeChallenge: { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' },
        device: text(80, 0),
      }),
    }, async (request) => {
      const { state, codeChallenge, device } = request.body;
      const code = ctx.accounts.createConnectCode(request.user!.id, device, codeChallenge);
      return { location: `${APP_REDIRECT}?${new URLSearchParams({ code, state })}` };
    });
  };
}

function libraryRoutes(ctx: Context) {
  type Ids = { Body: { flights: string[]; tracks: string[] } };
  return async (app: FastifyInstance) => {
    app.get('/library', async (request) => ({
      ...ctx.backup.library(request.user!.id),
      trashDays: ctx.settings.get('trashDays'),
      backupEnabled: ctx.settings.get('backupEnabled'),
    }));

    app.get<{ Params: { id: string } }>('/tracks/:id', { exposeHeadRoute: false, onRequest: reserveTransfer(ctx, TRACK_READ) }, async (request) => {
      const track = await ctx.backup.track(request.user!.id, request.params.id);
      if (!track) throw new HttpError(404, 'track_not_found', 'This track is not saved here');
      return track;
    });

    const bodyLimit = 4 * 1024 * 1024;
    app.post<Ids>('/library/trash', { schema: recordIds, bodyLimit }, async (request, reply) => {
      ctx.backup.trash(request.user!.id, request.body);
      return reply.code(204).send();
    });
    app.post<Ids>('/library/restore', { schema: recordIds, bodyLimit }, async (request, reply) => {
      ctx.backup.restore(request.user!.id, request.body);
      return reply.code(204).send();
    });
    app.post<Ids>('/library/erase', { schema: recordIds, bodyLimit }, async (request, reply) => {
      ctx.backup.erase(request.user!.id, request.body);
      return reply.code(204).send();
    });

    /** Same file as "Export my data" in the app, so either one can be read back here. */
    app.get('/export', { exposeHeadRoute: false, onRequest: reserveTransfer(ctx, TRACK_READ) }, async (request, reply) => {
      const date = new Date(ctx.now()).toISOString();
      reply.header('Content-Type', 'application/json; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename="planar-${date.slice(0, 10)}.json"`);
      return reply.send(Readable.from(exportLibrary(ctx, request.user!.id, date)));
    });

    app.post<{ Body: Record<string, unknown> }>('/import', { bodyLimit: IMPORT_LIMIT, onRequest: reserveTransfer(ctx, IMPORT_LIMIT), schema: { body: { type: 'object' } } }, async (request) =>
      importLibrary(ctx, request.user!.id, request.body));
  };
}

async function* exportLibrary(ctx: Context, userId: string, exportedAt: string): AsyncGenerator<string> {
  yield `{"formatVersion":${EXPORT_FORMAT},"exportedAt":${JSON.stringify(exportedAt)},"flights":[`;
  let separator = '';
  for (let after: string | null = ''; after !== null;) {
    const page: { items: { data: FlightData }[]; next: string | null } = ctx.backup.flightsAfter(userId, after, 200);
    for (const { data } of page.items) {
      yield separator + JSON.stringify(data);
      separator = ',';
    }
    after = page.next;
  }
  yield '],"tracks":[';
  separator = '';
  for (const id of ctx.backup.trackIds(userId)) {
    const track = await ctx.backup.track(userId, id);
    if (!track) continue;
    yield `${separator}${JSON.stringify({ id, ...track.track }).slice(0, -1)},"points":[`;
    separator = ',';
    const columns = Object.entries(EXPORT_NAMES) as [keyof Points, string][];
    for (let from = 0; from < track.points.t.length; from += 2000) {
      const chunk: string[] = [];
      for (let i = from; i < Math.min(from + 2000, track.points.t.length); i += 1) {
        chunk.push(JSON.stringify(Object.fromEntries(columns.map(([column, name]) => [name, track.points[column][i]]))));
      }
      yield (from ? ',' : '') + chunk.join(',');
    }
    yield ']}';
  }
  yield ']}';
}

/** Adds what is missing. What is already saved is never replaced by an older file. */
async function importLibrary(ctx: Context, userId: string, file: Record<string, unknown>) {
  if (file.formatVersion !== EXPORT_FORMAT || !Array.isArray(file.flights) || !Array.isArray(file.tracks)) {
    throw new HttpError(400, 'invalid_import', 'Choose a data file exported by Planar');
  }
  const known = ctx.backup.savedIds(userId);
  const revision = (value: unknown) => `import-${sha256(JSON.stringify(value)).slice(0, 40)}`;

  const flights = (file.flights as Record<string, unknown>[])
    .filter((data) => !known.flights.has(String(data?.id)))
    .map((data) => ({ id: data?.id, revision: revision(data), data }));
  // Everything is checked before anything is written.
  flights.forEach(checkFlight);
  const tracks = (file.tracks as Record<string, unknown>[])
    .filter((track) => !known.tracks.has(String(track?.id)) && track?.ended_at !== null)
    .map((track) => {
      const rows = Array.isArray(track?.points) ? (track.points as Record<string, unknown>[]) : [];
      const points = Object.fromEntries(Object.entries(EXPORT_NAMES).map(([column, name]) => [column, rows.map((row) => row?.[name] ?? null)]));
      const input = {
        revision: revision([track?.id, rows.length]),
        track: { flight_id: track?.flight_id ?? null, started_at: track?.started_at, ended_at: track?.ended_at, summary: track?.summary ?? null, simulated: track?.simulated ?? 0 },
        points,
      };
      checkTrack(input);
      return { id: String(track.id), input };
    });

  for (let from = 0; from < flights.length; from += 200) ctx.backup.saveFlights(userId, flights.slice(from, from + 200));
  for (const { id, input } of tracks) await ctx.backup.saveTrack(userId, id, input);
  return {
    flights: flights.length,
    tracks: tracks.length,
    skipped: file.flights.length + file.tracks.length - flights.length - tracks.length,
  };
}
