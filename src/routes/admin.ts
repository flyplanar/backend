import { statSync } from 'node:fs';
import { join } from 'node:path';
import type { TLSSocket } from 'node:tls';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { type Role, type User } from '../accounts.ts';
import { enforce, HttpError, type Context } from '../context.ts';
import { readableCode } from '../crypto.ts';
import { checkHttps } from '../https.ts';
import type { StatusProviderId } from '../flights/aerodatabox.ts';
import { providerHttpStatus } from '../flights/status-service.ts';
import { listSnapshots } from '../maintenance.ts';
import { OidcError, type OidcSettings } from '../oidc.ts';
import { DEFINITIONS, SettingError, type SettingKey, type SettingValues } from '../settings.ts';

const text = (maxLength: number, minLength = 1) => ({ type: 'string', minLength, maxLength }) as const;
const body = (properties: Record<string, unknown>, required = Object.keys(properties)) =>
  ({ body: { type: 'object', additionalProperties: false, required, properties } });
const role = { type: 'string', enum: ['admin', 'member'] } as const;

/** Refuses settings that would leave nobody able to sign in. */
function checkSignIn(ctx: Context, next: SettingValues, changed: SettingKey[], admin: User): void {
  if (next.oidcEnabled) {
    if (!next.oidcIssuer) throw new SettingError('oidcIssuer', 'is required to use single sign-on');
    if (!next.oidcClientId) throw new SettingError('oidcClientId', 'is required to use single sign-on');
    if (!next.publicUrl) throw new SettingError('publicUrl', 'is required to use single sign-on');
    if (!next.oidcIssuer.startsWith('https:') && !ctx.config.oidcAllowHttp) throw new SettingError('oidcIssuer', 'must use HTTPS');
  }
  if (next.passwordLogin) return;
  if (!next.oidcEnabled) throw new SettingError('passwordLogin', 'cannot be turned off without single sign-on');
  if (changed.includes('passwordLogin') && !admin.oidcLinked) {
    throw new SettingError('passwordLogin', 'cannot be turned off before your own account uses single sign-on');
  }
  if (changed.some((key) => key === 'oidcIssuer' || key === 'oidcClientId')) {
    throw new SettingError('passwordLogin', 'must be on while the identity provider changes');
  }
}

function checkAddress(ctx: Context, next: SettingValues, changed: SettingKey[], request: FastifyRequest): void {
  if (changed.some((key) => key === 'publicUrl' || key.startsWith('https'))) checkHttps(next, ctx.now(), ctx.https.publicAuthority);
  // Set by the environment, it is up to whoever runs the server.
  if (!next.httpsRedirect || ctx.settings.isLocked('httpsRedirect')) return;
  if (!changed.some((key) => key === 'httpsRedirect' || key === 'httpsMode' || key === 'publicUrl')) return;
  if (next.httpsMode === 'off') throw new SettingError('httpsRedirect', 'needs a certificate here');
  // Whoever turns this on proves that the address opens: nobody can be sent to a page that does not.
  if ((request.raw.socket as TLSSocket).encrypted !== true || `https://${request.headers.host}` !== next.publicUrl) {
    throw new SettingError('httpsRedirect', 'must be turned on from the https address');
  }
}

export function adminRoutes(ctx: Context) {
  return async (app: FastifyInstance) => {
    app.addHook('onRequest', async (request) => {
      if (!request.user) throw new HttpError(401, 'signed_out', 'Sign in to continue');
      if (request.user.role !== 'admin') throw new HttpError(403, 'admin_only', 'Only an administrator can do this');
    });

    app.get('/status', async () => {
      const now = ctx.now();
      const size = (name: string) => {
        try {
          return statSync(join(ctx.config.dataDir, name)).size;
        } catch {
          return 0;
        }
      };
      return {
        version: ctx.version,
        node: process.version,
        uptimeSeconds: Math.round(process.uptime()),
        databaseBytes: size('planar.sqlite') + size('planar.sqlite-wal'),
        snapshots: listSnapshots(ctx.config.dataDir),
        provider: { configured: ctx.status.configured, ...ctx.flights.providerCalls(now), checks: ctx.watches.state(), problems: ctx.status.problems() },
        watches: ctx.flights.countWatches(),
      };
    });

    app.get('/events', async () => ({ events: ctx.accounts.listEvents() }));

    // Settings

    app.get('/settings', async () => ({ ...ctx.settings.describe(), redirectUri: ctx.oidc.redirectUri() }));

    app.patch<{ Body: Record<string, unknown> }>('/settings', { schema: { body: { type: 'object' } } }, async (request) => {
      let patch = request.body;
      let { next, changed } = ctx.settings.preview(patch);
      // "Always use HTTPS" was proven for the previous address only. It has to be turned on again from the new one.
      const moved = changed.includes('publicUrl') || changed.includes('httpsMode');
      if (moved && next.httpsRedirect && !('httpsRedirect' in patch) && !ctx.settings.isLocked('httpsRedirect')) {
        patch = { ...patch, httpsRedirect: false };
        ({ next, changed } = ctx.settings.preview(patch));
      }
      checkSignIn(ctx, next, changed, request.user!);
      checkAddress(ctx, next, changed, request);
      ctx.settings.update(patch);
      if (changed.length) ctx.accounts.record('settings_changed', { userId: request.user!.id, detail: changed.join(', '), ip: request.ip });
      return { ...ctx.settings.describe(), redirectUri: ctx.oidc.redirectUri() };
    });

    app.get('/https', async () => ctx.https.state());

    /** Asks for a certificate now, after a mistake was fixed. Limited like the authority itself does. */
    app.post('/https/retry', async (request, reply) => {
      if (ctx.settings.get('httpsMode') !== 'automatic') throw new HttpError(409, 'https_not_automatic', 'Automatic certificates are off');
      enforce(ctx.limits.certificate, 'retry');
      ctx.accounts.record('certificate_requested', { userId: request.user!.id, ip: request.ip });
      void ctx.https.refresh(true);
      return reply.code(202).send(ctx.https.state());
    });

    /** Checks unsaved values against the provider, so a mistake is found before anyone is locked out. */
    app.post<{ Body: Record<string, unknown> }>('/oidc/test', { schema: { body: { type: 'object' } } }, async (request) => {
      const { next } = ctx.settings.preview(request.body);
      if (!next.oidcIssuer) throw new SettingError('oidcIssuer', 'is required');
      try {
        const metadata = (await ctx.oidc.discover(next satisfies OidcSettings)).serverMetadata();
        return { issuer: metadata.issuer, scopes: metadata.scopes_supported ?? null, redirectUri: ctx.oidc.redirectUri(next.publicUrl) };
      } catch (error) {
        if (error instanceof OidcError) throw new HttpError(422, error.code, error.message);
        throw error;
      }
    });

    app.post<{ Body: { provider: StatusProviderId } }>('/provider/test', {
      schema: body({ provider: { type: 'string', enum: [...DEFINITIONS.statusProvider.choices] } }),
    }, async (request, reply) => {
      try {
        const date = new Date(ctx.now()).toISOString().slice(0, 10);
        await ctx.status.getStatus({ number: 'AF6', date, from: 'CDG', to: 'JFK' }, { userId: request.user!.id, maxAgeMs: 0, automatic: true, only: request.body.provider });
        return reply.code(204).send();
      } catch (error) {
        const mapped = providerHttpStatus(error);
        throw new HttpError(422, mapped.code, mapped.message);
      }
    });

    // People. Their flights are never shown here.

    app.get('/users', async () => ({
      users: ctx.accounts.list().map((user) => ({ ...user, ...ctx.backup.count(user.id), devices: ctx.accounts.listDevices(user.id).length })),
    }));

    app.post<{ Body: { email: string; name: string; role: Role; withPassword: boolean } }>('/users', {
      schema: body({ email: text(254), name: text(80, 0), role, withPassword: { type: 'boolean' } }),
    }, async (request) => {
      // Generated here and shown once, so administrators do not pick weak ones for others.
      const password = request.body.withPassword ? readableCode(4) : null;
      const user = await ctx.accounts.create({ ...request.body, password });
      ctx.accounts.record('user_created', { userId: request.user!.id, detail: user.email, ip: request.ip });
      return { user, password };
    });

    app.patch<{ Params: { id: string }; Body: { name?: string; role?: Role; disabled?: boolean } }>('/users/:id', {
      schema: body({ name: text(80), role, disabled: { type: 'boolean' } }, []),
    }, async (request) => {
      const user = ctx.accounts.update(request.params.id, request.body);
      ctx.accounts.record('user_changed', { userId: request.user!.id, detail: user.email, ip: request.ip });
      return { user };
    });

    app.post<{ Params: { id: string } }>('/users/:id/password', async (request) => {
      const user = ctx.accounts.find(request.params.id);
      if (!user) throw new HttpError(404, 'user_not_found', 'This account no longer exists');
      const password = readableCode(4);
      await ctx.accounts.setPassword(user.id, password, user.id === request.user!.id ? request.sessionToken! : undefined);
      ctx.accounts.record('password_reset', { userId: request.user!.id, detail: user.email, ip: request.ip });
      return { password };
    });

    app.delete<{ Params: { id: string } }>('/users/:id', async (request, reply) => {
      const user = ctx.accounts.find(request.params.id);
      ctx.accounts.remove(request.params.id);
      ctx.accounts.record('user_deleted', { userId: request.user!.id === request.params.id ? null : request.user!.id, detail: user?.email, ip: request.ip });
      return reply.code(204).send();
    });
  };
}
