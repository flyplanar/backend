import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Device, User } from '../accounts.ts';
import { isRecordId } from '../backup.ts';
import { enforce, errorSchema, HttpError, reserveTransfer, TRACK_READ, type Context } from '../context.ts';
import { STATUS_PROVIDER_INFO } from '../flights/status-provider.ts';
import { providerHttpStatus } from '../flights/status-service.ts';
import { WatchLimitError, WatchScheduleError } from '../flights/watches.ts';

const DAY = 24 * 60 * 60 * 1000;
export const APP_REDIRECT = 'planar://instance';
export const TRACK_BODY_LIMIT = 32 * 1024 * 1024;

const FLIGHT_NUMBER = /^(?:[A-Z]{2,3}|[A-Z][0-9]|[0-9][A-Z])[0-9]{1,5}[A-Z]?$/;

/** Uppercased flight number without spaces (carrier designator, 1-5 digits, optional suffix), or null. */
export function normaliseFlightNumber(raw: string): string | null {
  const number = raw.replace(/\s+/g, '').toUpperCase();
  return FLIGHT_NUMBER.test(number) ? number : null;
}

const flightFields = {
  number: { type: 'string', minLength: 2, maxLength: 12, pattern: '^[A-Za-z0-9 ]+$' },
  date: { type: 'string', format: 'date' },
} as const;
const airport = { type: 'string', pattern: '^[A-Za-z]{3}$' } as const;
const idList = { type: 'array', maxItems: 5000, items: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,64}$' } } as const;
const watchSchema = {
  type: 'object',
  required: ['id', 'nextCheckAt'],
  properties: { id: { type: 'string' }, nextCheckAt: { type: 'string', format: 'date-time' } },
} as const;
const errors = Object.fromEntries([400, 401, 404, 413, 422, 429, 502, 503].map((status) => [status, errorSchema]));

const publicUser = (user: User) => ({ id: user.id, name: user.name, email: user.email });
const publicDevice = (device: Device) => ({ id: device.id, name: device.name });

/** Routes of the phone app. See docs/app-api.md. */
export function appRoutes(ctx: Context) {
  return async (root: FastifyInstance) => {
    root.get('/instance', { schema: { tags: ['Instance'], summary: 'What this instance offers', security: [] } }, async () => ({
      name: ctx.settings.get('instanceName'),
      version: ctx.version,
      api: 1,
      setupRequired: ctx.accounts.count() === 0,
      features: { status: ctx.status.configured, watches: ctx.status.configured, backup: ctx.settings.get('backupEnabled') },
    }));

    root.post<{ Body: { code: string; code_verifier: string; redirect_uri: string } }>('/auth/token', {
      schema: {
        tags: ['Connection'],
        summary: 'Exchange a one-time code for a device token',
        security: [],
        body: {
          type: 'object',
          required: ['code', 'code_verifier', 'redirect_uri'],
          properties: {
            code: { type: 'string', maxLength: 100 },
            code_verifier: { type: 'string', pattern: '^[A-Za-z0-9._~-]{43,128}$' },
            redirect_uri: { type: 'string', maxLength: 100 },
          },
        },
      },
    }, async (request) => {
      enforce(ctx.limits.signInAddress, request.ip);
      const challenge = createHash('sha256').update(request.body.code_verifier).digest('base64url');
      const result = request.body.redirect_uri === APP_REDIRECT ? ctx.accounts.redeemConnectCode(request.body.code, challenge) : null;
      if (!result) throw new HttpError(400, 'invalid_grant', 'This code is wrong, already used or expired');
      ctx.accounts.record('device_connected', { userId: result.user.id, detail: result.device.name, ip: request.ip });
      return { token: result.token, device: publicDevice(result.device), user: publicUser(result.user) };
    });

    // Everything below needs a device token. It is checked before the body is read.
    await root.register(async (app) => {
      app.addHook('onRequest', async (request) => {
        const [scheme, token] = (request.headers.authorization ?? '').split(' ', 2);
        const found = scheme?.toLowerCase() === 'bearer' && token && token.length <= 200 ? ctx.accounts.deviceByToken(token) : null;
        if (!found) throw new HttpError(401, 'unauthorized', 'A valid device token is required');
        request.user = found.user;
        request.device = found.device;
        const isBackup = request.routeOptions.url?.startsWith('/v1/backup/');
        enforce(isBackup ? ctx.limits.backup : ctx.limits.api, found.device.id);
      });

      app.get('/me', { schema: { tags: ['Connection'], summary: 'The connected phone and its account' } }, async (request) => ({
        device: publicDevice(request.device!),
        user: publicUser(request.user!),
      }));

      app.delete('/me/device', { schema: { tags: ['Connection'], summary: 'Disconnect this phone' } }, async (request, reply) => {
        ctx.accounts.removeDevice(request.user!.id, request.device!.id);
        ctx.accounts.record('device_removed', { userId: request.user!.id, detail: request.device!.name, ip: request.ip });
        return reply.code(204).send();
      });

      await app.register(backupRoutes(ctx));
      await app.register(flightRoutes(ctx));
    });
  };
}

function backupRoutes(ctx: Context) {
  return async (app: FastifyInstance) => {
    app.addHook('onRequest', async () => {
      if (!ctx.settings.get('backupEnabled')) throw new HttpError(503, 'backup_disabled', 'Backup is turned off on this instance');
    });
    const done = (deviceId: string) => ctx.database.run('UPDATE devices SET last_backup_at = ? WHERE id = ?', ctx.now(), deviceId);

    app.get('/backup/manifest', { schema: { tags: ['Backup'], summary: 'Revisions already saved' } }, async (request) => {
      const manifest = ctx.backup.manifest(request.user!.id);
      done(request.device!.id);
      return manifest;
    });

    app.post<{ Body: { items: unknown[] } }>('/backup/flights', {
      bodyLimit: 2 * 1024 * 1024,
      schema: {
        tags: ['Backup'],
        summary: 'Save flights',
        body: { type: 'object', required: ['items'], properties: { items: { type: 'array', minItems: 1, maxItems: 200 } } },
      },
    }, async (request) => {
      const saved = ctx.backup.saveFlights(request.user!.id, request.body.items);
      done(request.device!.id);
      return { saved };
    });

    app.get<{ Querystring: { after?: string; limit?: string } }>('/backup/flights', {
      schema: {
        tags: ['Backup'],
        summary: 'Read saved flights, page by page',
        querystring: {
          type: 'object',
          properties: { after: { type: 'string', maxLength: 64 }, limit: { type: 'string', pattern: '^(?:[1-9][0-9]?|1[0-9]{2}|200)$' } },
        },
      },
    }, async (request) => ctx.backup.flightsAfter(request.user!.id, request.query.after ?? '', Number(request.query.limit ?? 200)));

    app.put<{ Params: { id: string }; Body: unknown }>('/backup/tracks/:id', {
      bodyLimit: TRACK_BODY_LIMIT,
      onRequest: reserveTransfer(ctx, TRACK_BODY_LIMIT),
      schema: { tags: ['Backup'], summary: 'Save one recorded track', body: { type: 'object' } },
    }, async (request, reply) => {
      await ctx.backup.saveTrack(request.user!.id, request.params.id, request.body);
      done(request.device!.id);
      return reply.code(204).send();
    });

    app.get<{ Params: { id: string } }>('/backup/tracks/:id', { exposeHeadRoute: false, onRequest: reserveTransfer(ctx, TRACK_READ), schema: { tags: ['Backup'], summary: 'Read one recorded track' } }, async (request) => {
      const track = isRecordId(request.params.id) ? await ctx.backup.track(request.user!.id, request.params.id, false) : null;
      if (!track) throw new HttpError(404, 'track_not_found', 'This track is not saved here');
      return track;
    });

    app.post<{ Body: { flights?: string[]; tracks?: string[] } }>('/backup/deletions', {
      bodyLimit: 1024 * 1024,
      schema: {
        tags: ['Backup'],
        summary: 'Move flights and tracks to the trash',
        body: { type: 'object', additionalProperties: false, properties: { flights: idList, tracks: idList } },
      },
    }, async (request, reply) => {
      ctx.backup.trash(request.user!.id, { flights: request.body.flights ?? [], tracks: request.body.tracks ?? [] });
      return reply.code(204).send();
    });
  };
}

function flightRoutes(ctx: Context) {
  return async (app: FastifyInstance) => {
    const parse = (input: { number: string; date: string; from: string; to: string }) => {
      const number = normaliseFlightNumber(input.number);
      if (!number) throw new HttpError(400, 'invalid_flight_number', 'Flight number must be a carrier code followed by 1 to 5 digits');
      if (Math.abs(Date.parse(input.date) - ctx.now()) > 366 * DAY) {
        throw new HttpError(400, 'date_out_of_range', 'The date must be within a year');
      }
      return { number, date: input.date, from: input.from.toUpperCase(), to: input.to.toUpperCase() };
    };

    app.get<{ Params: { number: string; date: string }; Querystring: { from: string; to: string } }>('/flights/:number/:date', {
      schema: {
        tags: ['Flights'],
        summary: 'Get normalized flight status',
        params: { type: 'object', required: ['number', 'date'], properties: flightFields },
        querystring: { type: 'object', required: ['from', 'to'], properties: { from: airport, to: airport } },
        response: {
          200: {
            type: 'object',
            required: ['report', 'attribution'],
            properties: {
              report: { type: 'object', additionalProperties: true },
              attribution: { type: 'object', required: ['name', 'url'], properties: { name: { type: 'string' }, url: { type: 'string' } } },
            },
          },
          ...errors,
        },
      },
    }, async (request, reply) => {
      const query = parse({ ...request.params, ...request.query });
      let result;
      try {
        result = await ctx.status.getStatus(query, { userId: request.user!.id, allowStale: true });
      } catch (error) {
        const mapped = providerHttpStatus(error);
        throw new HttpError(mapped.status, mapped.code, mapped.message);
      }
      reply.header('X-Planar-Cache', result.stale ? 'STALE' : result.cached ? 'HIT' : 'MISS');
      if (!result.report) throw new HttpError(404, 'flight_not_found', 'No matching flight was found');
      return { report: result.report, attribution: STATUS_PROVIDER_INFO[result.report.provider] };
    });

    app.post<{ Body: { number: string; date: string; from: string; to: string; expoPushToken: string; locale?: 'en' | 'fr' } }>('/watches', {
      schema: {
        tags: ['Watches'],
        summary: 'Watch a flight and notify this phone of changes',
        body: {
          type: 'object',
          required: ['number', 'date', 'from', 'to', 'expoPushToken'],
          additionalProperties: false,
          properties: {
            ...flightFields,
            from: airport,
            to: airport,
            expoPushToken: { type: 'string', maxLength: 256, pattern: '^(Expo|Exponent)PushToken\\[[A-Za-z0-9_-]+\\]$' },
            locale: { type: 'string', enum: ['en', 'fr'], default: 'en' },
          },
        },
        response: { 200: watchSchema, 201: watchSchema, ...errors },
      },
    }, async (request, reply) => {
      const flight = parse(request.body);
      let result;
      try {
        result = await ctx.watches.create({
          ...flight,
          userId: request.user!.id,
          deviceId: request.device!.id,
          expoPushToken: request.body.expoPushToken,
          locale: request.body.locale ?? 'en',
        });
      } catch (error) {
        if (error instanceof WatchLimitError) {
          throw new HttpError(429, error.scope === 'device' ? 'watch_limit_device' : 'watch_limit_instance', error.message);
        }
        if (error instanceof WatchScheduleError) throw new HttpError(422, error.code, error.message);
        const mapped = providerHttpStatus(error);
        throw new HttpError(mapped.status, mapped.code, mapped.message);
      }
      if (!result) throw new HttpError(404, 'flight_not_found', 'No matching flight was found');
      return reply.code(result.created ? 201 : 200).send({ id: result.watch.id, nextCheckAt: new Date(result.watch.nextCheckAt).toISOString() });
    });

    app.delete<{ Params: { id: string } }>('/watches/:id', {
      schema: {
        tags: ['Watches'],
        summary: 'Stop watching a flight',
        params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } },
      },
    }, async (request, reply) => {
      if (!ctx.watches.delete(request.params.id, request.user!.id)) throw new HttpError(404, 'watch_not_found', 'Watch was not found');
      return reply.code(204).send();
    });
  };
}
