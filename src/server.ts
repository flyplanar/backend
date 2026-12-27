import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { TLSSocket } from 'node:tls';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import swagger from '@fastify/swagger';
import Fastify, { type FastifyInstance } from 'fastify';
import type { issueCertificate } from './acme.ts';
import { AccountError, Accounts } from './accounts.ts';
import { BackupError, BackupStore } from './backup.ts';
import type { Config } from './config.ts';
import { HttpError, type Context } from './context.ts';
import { BusyError, loadMasterKey, readableCode, SecretBox } from './crypto.ts';
import { Database } from './database.ts';
import { HttpsService } from './https.ts';
import { FlightStatusService } from './flights/status-service.ts';
import { FlightStore } from './flights/store.ts';
import { WatchService } from './flights/watches.ts';
import { RateLimiter, TransferBudget } from './limits.ts';
import { takeDailySnapshot } from './maintenance.ts';
import { OidcError, OidcService } from './oidc.ts';
import { appRoutes } from './routes/app.ts';
import { webRoutes } from './routes/web.ts';
import { DEFINITIONS, SettingError, Settings } from './settings.ts';

const MINUTE = 60 * 1000;
const { version } = JSON.parse(readFileSync(resolve(import.meta.dirname, '../package.json'), 'utf8')) as { version: string };

export interface ServerOptions {
  config: Config;
  env?: NodeJS.ProcessEnv;
  /** Tests only: keep everything in memory. */
  inMemory?: boolean;
  fetcher?: typeof fetch;
  now?: () => number;
  /** Tests only: the clock above does not move by itself. */
  wait?: (ms: number) => Promise<void>;
  /** Runs flight watches, clean-up and daily snapshots. */
  background?: boolean;
  /** Tests only: replaces the certificate authority. */
  issueCertificate?: typeof issueCertificate;
}

export async function buildServer(options: ServerOptions): Promise<{ app: FastifyInstance; ctx: Context }> {
  const { config } = options;
  const now = options.now ?? Date.now;
  if (!options.inMemory) mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  const box = new SecretBox(options.inMemory ? (config.secretKey ?? 'in-memory-key-for-tests-only-000000') : loadMasterKey(config.dataDir, config.secretKey));
  const database = new Database(options.inMemory ? ':memory:' : join(config.dataDir, 'planar.sqlite'));
  const settings = new Settings(database, box, options.env ?? {});
  const accounts = new Accounts(database, now);
  const flights = new FlightStore(database);
  const status = new FlightStatusService(() => ({
    provider: settings.get('statusProvider'),
    key: settings.get(`${settings.get('statusProvider')}Key`),
    fallbacks: settings.get('statusFallback')
      ? DEFINITIONS.statusProvider.choices.filter((id) => id !== settings.get('statusProvider')).map((id) => ({ provider: id, key: settings.get(`${id}Key`) }))
      : [],
    gateway: settings.get('aerodataboxGateway'),
    monthlyCalls: settings.get('providerMonthlyCalls'),
    dailyCallsPerUser: settings.get('providerDailyCallsPerUser'),
  }), flights, options.fetcher, now, options.wait);
  const watches = new WatchService(flights, status, {
    fetcher: options.fetcher,
    now,
    // Fixed messages without credentials: raw provider errors are never printed.
    onError: (message) => console.error(message),
    limits: () => ({ perDevice: settings.get('watchLimitPerDevice'), total: settings.get('watchLimitTotal') }),
  });
  settings.onChange((keys) => {
    if (keys.some((key) => /^(statusProvider|statusFallback|provider|aerodatabox|flightaware|airlabs)/.test(key))) watches.resume();
  });
  const quarter = 15 * MINUTE;
  const ctx: Context = {
    version,
    config,
    database,
    settings,
    accounts,
    backup: new BackupStore(database, () => settings.get('backupQuotaMb') * 1024 * 1024 || null, now),
    oidc: new OidcService(settings, box, { allowHttp: config.oidcAllowHttp, now }),
    https: new HttpsService(settings, database, box, config, now, options.issueCertificate),
    flights,
    status,
    watches,
    setupCode: config.setupCode ?? readableCode(),
    now,
    transfers: new TransferBudget(192 * 1024 * 1024),
    limits: {
      api: new RateLimiter(60, MINUTE, now),
      backup: new RateLimiter(600, MINUTE, now),
      web: new RateLimiter(300, MINUTE, now),
      read: new RateLimiter(600, MINUTE, now),
      certificate: new RateLimiter(4, 60 * MINUTE, now),
      signInPair: new RateLimiter(10, quarter, now),
      signInAccount: new RateLimiter(50, quarter, now),
      signInAddress: new RateLimiter(100, quarter, now),
    },
  };

  const hops = config.trustProxy;
  const app = Fastify({
    logger: false,
    bodyLimit: 64 * 1024,
    // Trusts the nearest proxies only, so a client cannot invent its own address.
    trustProxy: hops === false ? false : (_address, hop) => hop < hops,
    // Without these, a client could hold connections open forever by never finishing a request.
    requestTimeout: 2 * MINUTE,
    http: { headersTimeout: 15_000, connectionsCheckingInterval: 5000 },
    routerOptions: { maxParamLength: 200 },
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  });
  app.server.maxConnections = 1000;
  app.decorateRequest('user', null);
  app.decorateRequest('device', null);
  app.decorateRequest('sessionToken', null);

  app.setErrorHandler((error: Error & { statusCode?: number; code?: string; validation?: unknown }, request, reply) => {
    let code = 'internal_error';
    let message = 'Something went wrong on this instance. Its log has the details.';
    let statusCode = 500;
    const extra: Record<string, unknown> = {};
    if (error instanceof HttpError || error instanceof AccountError || error instanceof BackupError) {
      ({ code, message } = error);
      statusCode = error.status;
      if (error instanceof HttpError && error.retryAfter) reply.header('Retry-After', String(error.retryAfter));
    } else if (error instanceof SettingError) {
      statusCode = 400;
      code = 'invalid_setting';
      message = error.message;
      extra.setting = error.key;
    } else if (error instanceof BusyError) {
      statusCode = 503;
      code = 'sign_in_busy';
      ({ message } = error);
      reply.header('Retry-After', '5');
    } else if (error instanceof OidcError) {
      statusCode = 502;
      ({ code, message } = error);
    } else if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
      statusCode = error.statusCode;
      code = statusCode === 413 ? 'too_large' : 'invalid_request';
      message = statusCode === 413 ? 'This request is too large' : error.message;
    } else {
      console.error(`${request.method} ${request.routeOptions.url ?? 'unknown route'} failed:`, error);
    }
    // The body of a refused request may still be on its way: do not wait for it.
    if (statusCode === 401 || statusCode === 413 || code === 'busy') reply.header('Connection', 'close');
    return reply.code(statusCode).type('application/json').send({ error: code, message, ...extra });
  });

  // Never while HTTPS does not work: people would be sent to a page that cannot open.
  app.addHook('onRequest', async (request, reply) => {
    if (request.protocol === 'https' || !settings.get('httpsRedirect') || !ctx.https.ready) return;
    if (request.url === '/health' || request.url.startsWith('/.well-known/acme-challenge/')) return;
    if (request.method !== 'GET' && request.method !== 'HEAD') throw new HttpError(403, 'https_required', 'Use the https:// address of this instance');
    return reply.redirect(`${settings.get('publicUrl')}${request.url.startsWith('/') ? request.url : '/'}`, 307);
  });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Cross-Origin-Resource-Policy', 'same-origin');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    reply.header('Permissions-Policy', 'camera=(), geolocation=(), microphone=()');
    reply.header('Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    // Browsers obey this even when HTTPS is gone. A proxy keeps its certificate by itself; ours can be turned off or expire.
    if ((request.raw.socket as TLSSocket).encrypted) reply.header('Strict-Transport-Security', `max-age=${ctx.https.strictSeconds}`);
    else if (settings.get('httpsMode') === 'off' && settings.get('publicUrl').startsWith('https:')) reply.header('Strict-Transport-Security', 'max-age=31536000');
    if (!request.url.startsWith('/assets/')) reply.header('Cache-Control', 'no-store');
    return payload;
  });

  await app.register(cookie);
  await app.register(swagger, {
    openapi: {
      openapi: '3.0.3',
      info: { title: 'Planar instance API', description: 'What the Planar app uses. Each phone has its own bearer token.', version },
      servers: [{ url: '/' }],
      components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } } },
      security: [{ bearerAuth: [] }],
    },
    // Only the app API is a public contract; the web interface routes may change at any time.
    transform: ({ schema, url }) => ({ schema: url.startsWith('/v1/') ? schema : { ...schema, hide: true }, url }),
  });

  app.get('/health', async () => {
    database.get('SELECT 1');
    return { status: 'ok' };
  });
  app.get<{ Params: { token: string } }>('/.well-known/acme-challenge/:token', { schema: { hide: true } }, async (request, reply) => {
    const answer = ctx.https.challenge(request.params.token);
    if (!answer) throw new HttpError(404, 'not_found', 'There is nothing at this address');
    return reply.type('text/plain').send(answer);
  });
  await app.register(appRoutes(ctx), { prefix: '/v1' });
  await app.register(webRoutes(ctx), { prefix: '/api' });
  app.get('/openapi.json', async () => app.swagger());

  const hasWeb = existsSync(join(config.webDir, 'index.html'));
  if (hasWeb) await app.register(fastifyStatic, { root: config.webDir, wildcard: false, preCompressed: true, immutable: true, maxAge: '1y', index: 'index.html' });
  app.setNotFoundHandler(async (request, reply) => {
    const path = request.url.split('?', 1)[0]!;
    // Pages are drawn by the web interface: any other path returns it.
    if (hasWeb && (request.method === 'GET' || request.method === 'HEAD') && !/^\/(?:api|v1|assets)(?:\/|$)/.test(path) && !path.includes('.')) return reply.sendFile('index.html');
    throw new HttpError(404, 'not_found', 'There is nothing at this address');
  });

  let timer: NodeJS.Timeout | null = null;
  let housekeeping: Promise<void> = Promise.resolve();
  const keepHouse = async () => {
    try {
      accounts.purge();
      flights.purgeExpired(now());
      ctx.backup.purgeTrash(settings.get('trashDays'));
      if (accounts.count() > 0) await takeDailySnapshot(database, config.dataDir, settings.get('snapshotKeep'), now());
    } catch (error) {
      console.error('Clean-up or daily snapshot failed:', error);
    }
  };
  app.addHook('onReady', async () => {
    if (!options.background) return;
    watches.start();
    housekeeping = keepHouse();
    timer = setInterval(() => {
      housekeeping = housekeeping.then(keepHouse);
    }, 60 * MINUTE);
    timer.unref();
  });
  // Before the listeners stop: open HTTPS connections must not hold the shutdown.
  app.addHook('preClose', async () => ctx.https.stop());
  app.addHook('onClose', async () => {
    if (timer) clearInterval(timer);
    await watches.stop();
    await housekeeping;
    database.close();
  });

  return { app, ctx };
}
