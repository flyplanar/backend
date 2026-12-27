import { LETS_ENCRYPT, type issueCertificate } from '../src/acme.ts';
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { Config } from '../src/config.ts';
import { buildServer } from '../src/server.ts';
import { FakeNetwork } from './helpers.ts';

export const ORIGIN = 'https://planar.test';
export const PASSWORD = 'correct horse battery';

export const testConfig: Config = {
  host: '127.0.0.1', port: 3000, httpsPort: 3443, acmeDirectory: LETS_ENCRYPT, dataDir: '/nonexistent', trustProxy: false, secretKey: null, setupCode: 'TEST-CODE-1234',
  forcePasswordLogin: false, oidcAllowHttp: true, webDir: '/nonexistent',
};

/** A browser: keeps cookies and sends what same-origin requests send. */
export class Browser {
  readonly cookies = new Map<string, string>();
  private readonly inject: (options: InjectOptions) => Promise<LightMyRequestResponse>;
  constructor(inject: (options: InjectOptions) => Promise<LightMyRequestResponse>) {
    this.inject = inject;
  }

  async send(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object, headers: Record<string, string> = {}) {
    const response = await this.inject({
      method, url, payload,
      headers: {
        host: 'planar.test', origin: ORIGIN, 'sec-fetch-site': 'same-origin', 'x-planar-web': '1',
        cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '), ...headers,
      },
    });
    for (const { name, value, maxAge } of response.cookies) {
      if (!value || maxAge === 0) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return response;
  }

  get = (url: string, headers?: Record<string, string>) => this.send('GET', url, undefined, headers);
  post = (url: string, payload: object = {}, headers?: Record<string, string>) => this.send('POST', url, payload, headers);
  patch = (url: string, payload: object) => this.send('PATCH', url, payload);
  delete = (url: string) => this.send('DELETE', url);
}

export async function startInstance(options: { config?: Partial<Config>; env?: NodeJS.ProcessEnv; setup?: boolean; issueCertificate?: typeof issueCertificate; now?: number } = {}) {
  const clock = { now: options.now ?? Date.parse('2026-12-22T12:00:00Z') };
  const network = new FakeNetwork();
  const { app, ctx } = await buildServer({
    config: { ...testConfig, ...options.config }, env: options.env, inMemory: true, fetcher: network.fetch, now: () => clock.now, wait: async () => undefined,
    issueCertificate: options.issueCertificate,
  });
  const browser = () => new Browser((request) => app.inject(request));
  const admin = browser();
  if (options.setup !== false) {
    await admin.post('/api/setup', { code: 'test-code-1234', email: 'admin@example.org', name: 'Admin', password: PASSWORD, publicUrl: ORIGIN });
  }
  /** Creates an account and signs it in. */
  const member = async (email: string) => {
    const { password } = (await admin.post('/api/admin/users', { email, name: email, role: 'member', withPassword: true })).json();
    const user = browser();
    await user.post('/api/login', { email, password });
    return user;
  };
  const phone = async (user: Browser, name = 'Phone') => {
    const { token } = (await user.post('/api/devices', { name })).json() as { token: string };
    const send = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
      app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
    return { token, send };
  };
  return { app, ctx, clock, network, browser, admin, member, phone, close: () => app.close() };
}

export function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export const flight = (id: string, extra: Record<string, unknown> = {}) => ({
  id, revision: `r-${id}`,
  data: {
    id, carrier: 'TP', number: '123', departure_date: '2026-12-21', dep_ident: 'LPPT', dep_code: 'LIS', dep_name: 'Lisbon', dep_lat: 38.77, dep_lon: -9.13,
    arr_ident: 'LPPR', arr_code: 'OPO', arr_name: 'Porto', arr_lat: 41.24, arr_lon: -8.68, seat: '12A', source: 'manual', created_at: 1, updated_at: 1, ...extra,
  },
});

export function track(n = 3, extra: Record<string, unknown> = {}) {
  const list = <T>(make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));
  return {
    revision: 'rev-1',
    track: { flight_id: 'flight-0001', started_at: 1000, ended_at: 1000 + n * 1000, summary: '{"distanceM":1000}', simulated: 0, ...extra },
    points: {
      t: list((i) => 1000 + i * 1000), lat: list((i) => 38 + i / 1000), lon: list((i) => -9 + i / 1000), alt_gnss_m: list(() => 100.5),
      ground_speed_mps: list(() => 80), track_deg: list(() => null), vertical_speed_mps: list(() => null), pressure_hpa: list(() => null),
      h_accuracy_m: list(() => 5), source: list(() => 'gnss'), phase: list(() => 'cruise'),
    },
    battery: [{ t: 1000, level: 0.8, charging: 0 }],
  };
}

/** A small but real OpenID Connect provider over HTTP, with knobs to misbehave. */
export async function startProvider() {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const attacker = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const codes = new Map<string, URLSearchParams>();
  const state = {
    claims: { sub: 'alice', email: 'alice@example.org', email_verified: true, name: 'Alice' } as Record<string, unknown>,
    wrongNonce: false,
    forged: false,
    audience: 'planar',
  };
  const server: Server = createServer((request, response) => {
    void (async () => {
      const issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const url = new URL(request.url!, issuer);
      const json = (body: unknown, status = 200) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (url.pathname === '/.well-known/openid-configuration') {
        return json({
          issuer, authorization_endpoint: process.env.TEST_AUTHORIZE ?? `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`,
          userinfo_endpoint: `${issuer}/userinfo`, response_types_supported: ['code'], subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'],
        });
      }
      if (url.pathname === '/jwks') return json({ keys: [jwk] });
      if (url.pathname === '/userinfo') return json(state.claims);
      if (url.pathname === '/token') {
        let raw = '';
        for await (const chunk of request) raw += chunk;
        const form = new URLSearchParams(raw);
        const asked = codes.get(form.get('code') ?? '');
        codes.delete(form.get('code') ?? '');
        const challenge = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
        // RFC 6749 section 2.3.1: both parts are form-encoded before Base64.
        const basic = Buffer.from((request.headers.authorization ?? '').replace('Basic ', ''), 'base64').toString();
        if (!asked || asked.get('code_challenge') !== challenge || decodeURIComponent(basic) !== 'planar:provider-secret') return json({ error: 'invalid_grant' }, 400);
        const idToken = await new SignJWT({ nonce: state.wrongNonce ? 'other' : asked.get('nonce'), sub: String(state.claims.sub) })
          .setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(issuer).setAudience(state.audience).setIssuedAt().setExpirationTime('5m')
          .sign(state.forged ? attacker.privateKey : privateKey);
        return json({ access_token: 'access', token_type: 'Bearer', id_token: idToken });
      }
      return json({}, 404);
    })();
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    issuer,
    state,
    /** Plays the person approving at the provider: returns the callback path. */
    approve(location: string): string {
      const url = new URL(location);
      const code = randomBytes(8).toString('hex');
      codes.set(code, url.searchParams);
      return `/api/oidc/callback?${new URLSearchParams({ code, state: url.searchParams.get('state')! })}`;
    },
    settings: { oidcEnabled: true, oidcIssuer: issuer, oidcClientId: 'planar', oidcClientSecret: 'provider-secret' },
    close: () => new Promise((done) => server.close(done)),
  };
}
