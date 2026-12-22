import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Accounts, Device, User } from './accounts.ts';
import type { BackupStore } from './backup.ts';
import type { Config } from './config.ts';
import type { Database } from './database.ts';
import type { FlightStatusService } from './flights/status-service.ts';
import type { FlightStore } from './flights/store.ts';
import type { WatchService } from './flights/watches.ts';
import type { RateLimiter } from './limits.ts';
import type { OidcService } from './oidc.ts';
import type { Settings } from './settings.ts';

/** Everything a route may need, built once in server.ts. */
export interface Context {
  version: string;
  config: Config;
  database: Database;
  settings: Settings;
  accounts: Accounts;
  backup: BackupStore;
  oidc: OidcService;
  flights: FlightStore;
  status: FlightStatusService;
  watches: WatchService;
  setupCode: string;
  now: () => number;
  limits: Record<'api' | 'backup' | 'signInAccount' | 'signInPair' | 'signInAddress' | 'web', RateLimiter>;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: User | null;
    device: Device | null;
    sessionToken: string | null;
  }
}

export class HttpError extends Error {
  override name = 'HttpError';
  readonly status: number;
  readonly code: string;
  readonly retryAfter: number | undefined;
  constructor(status: number, code: string, message: string, retryAfter?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export function enforce(limiter: RateLimiter, key: string): void {
  const wait = limiter.take(key);
  if (wait) throw new HttpError(429, 'rate_limited', 'Too many requests, try again shortly', wait);
}

export const SESSION_COOKIE = 'planar_session';
export const OIDC_COOKIE = 'planar_oidc';

/** HTTPS as seen by the browser: a proxy may talk plain HTTP to this server. */
function isSecure(ctx: Context, request: FastifyRequest): boolean {
  if (request.protocol === 'https') return true;
  const origin = request.headers.origin;
  if (origin) return origin.startsWith('https:');
  return ctx.settings.get('publicUrl').startsWith('https:');
}

export function setCookie(ctx: Context, request: FastifyRequest, reply: FastifyReply, name: string, value: string, path: string, maxAge: number): void {
  reply.setCookie(name, value, { path, httpOnly: true, sameSite: 'lax', secure: isSecure(ctx, request), maxAge });
}

export const errorSchema = {
  type: 'object',
  required: ['error', 'message'],
  properties: { error: { type: 'string' }, message: { type: 'string' } },
} as const;
