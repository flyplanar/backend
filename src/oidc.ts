import * as client from 'openid-client';
import type { OidcIdentity } from './accounts.ts';
import type { SecretBox } from './crypto.ts';
import type { Settings, SettingValues } from './settings.ts';

const FLOW_MS = 10 * 60 * 1000;
const DISCOVERY_MS = 60 * 60 * 1000;
const PURPOSE = 'oidc-flow';

export type OidcSettings = Pick<SettingValues,
  'oidcIssuer' | 'oidcClientId' | 'oidcClientSecret' | 'oidcTokenAuth' | 'oidcScopes' | 'oidcGroupsClaim' | 'oidcAllowedGroups' | 'oidcAdminGroup'>;

export class OidcError extends Error {
  override name = 'OidcError';
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

interface Flow {
  state: string;
  nonce: string;
  verifier: string;
  returnTo: string;
  /** Set when a signed-in person links single sign-on to their account. */
  linkUserId: string | null;
  expiresAt: number;
}

export const splitGroups = (value: string) => value.split(',').map((group) => group.trim()).filter(Boolean);

/** Only paths of this site: anything else could send people to another one after signing in. */
export function safeReturnPath(value: string | undefined): string {
  if (!value || value.length > 2000 || !/^\/(?![/\\])[\x21-\x7e]*$/.test(value) || value.includes('\\')) return '/';
  return value;
}

/** Tells administrators why, without the provider's answer, which can hold tokens. */
function explain(what: string, error: unknown): void {
  const { code, message } = error as { code?: string; message?: string };
  console.error(`OpenID Connect: ${what} (${[code, message].filter(Boolean).join(': ').slice(0, 200)})`);
}

/** Sign-in with OpenID Connect: authorization code flow with PKCE, state and nonce. */
export class OidcService {
  private readonly settings: Settings;
  private readonly box: SecretBox;
  private readonly allowHttp: boolean;
  private readonly now: () => number;
  private cached: { key: string; config: client.Configuration; expiresAt: number } | null = null;

  constructor(settings: Settings, box: SecretBox, options: { allowHttp: boolean; now?: () => number }) {
    this.settings = settings;
    this.box = box;
    this.allowHttp = options.allowHttp;
    this.now = options.now ?? Date.now;
  }

  get enabled(): boolean {
    return this.settings.get('oidcEnabled') && this.settings.get('oidcIssuer') !== '' && this.settings.get('oidcClientId') !== '';
  }

  redirectUri(publicUrl = this.settings.get('publicUrl')): string {
    return `${publicUrl}/api/oidc/callback`;
  }

  private current(): OidcSettings {
    const keys = ['oidcIssuer', 'oidcClientId', 'oidcClientSecret', 'oidcTokenAuth', 'oidcScopes', 'oidcGroupsClaim', 'oidcAllowedGroups', 'oidcAdminGroup'] as const;
    return Object.fromEntries(keys.map((key) => [key, this.settings.get(key)])) as OidcSettings;
  }

  /** Reads the provider's configuration. Also used to test settings before saving them. */
  async discover(values: OidcSettings = this.current()): Promise<client.Configuration> {
    const key = JSON.stringify([values.oidcIssuer, values.oidcClientId, values.oidcClientSecret, values.oidcTokenAuth]);
    if (this.cached?.key === key && this.cached.expiresAt > this.now()) return this.cached.config;
    const issuer = new URL(values.oidcIssuer);
    if (issuer.protocol !== 'https:' && !this.allowHttp) throw new OidcError('oidc_insecure', 'The identity provider address must use HTTPS');
    const secret = values.oidcClientSecret;
    const authentication = !secret ? client.None() : values.oidcTokenAuth === 'post' ? client.ClientSecretPost(secret) : client.ClientSecretBasic(secret);
    let config: client.Configuration;
    try {
      config = await client.discovery(issuer, values.oidcClientId, undefined, authentication, {
        timeout: 10,
        // The library skips the ID token signature by default, relying on TLS alone. Always check it.
        execute: [client.enableNonRepudiationChecks, ...(this.allowHttp ? [client.allowInsecureRequests] : [])],
      });
    } catch (error) {
      explain('Discovery failed', error);
      throw new OidcError('oidc_unreachable', 'The identity provider did not answer with a valid OpenID Connect configuration');
    }
    this.cached = { key, config, expiresAt: this.now() + DISCOVERY_MS };
    return config;
  }

  /** Where to send the browser, and the sealed cookie that ties the answer to this browser. */
  async start(returnTo: string, linkUserId: string | null): Promise<{ location: string; cookie: string; maxAgeSeconds: number }> {
    const config = await this.discover();
    const flow: Flow = {
      state: client.randomState(),
      nonce: client.randomNonce(),
      verifier: client.randomPKCECodeVerifier(),
      returnTo,
      linkUserId,
      expiresAt: this.now() + FLOW_MS,
    };
    const location = client.buildAuthorizationUrl(config, {
      redirect_uri: this.redirectUri(),
      scope: this.settings.get('oidcScopes'),
      state: flow.state,
      nonce: flow.nonce,
      code_challenge: await client.calculatePKCECodeChallenge(flow.verifier),
      code_challenge_method: 'S256',
    });
    return { location: location.href, cookie: this.box.seal(JSON.stringify(flow), PURPOSE), maxAgeSeconds: FLOW_MS / 1000 };
  }

  /** What this browser was doing when it left for the provider, to bring it back there even after a refusal. */
  flow(cookie: string | undefined): Flow | null {
    const opened = cookie ? this.box.open(cookie, PURPOSE) : null;
    return opened ? (JSON.parse(opened) as Flow) : null;
  }

  async finish(cookie: string | undefined, query: string): Promise<{ identity: OidcIdentity; returnTo: string; linkUserId: string | null }> {
    const flow = this.flow(cookie);
    if (!flow || flow.expiresAt <= this.now()) throw new OidcError('oidc_expired', 'This sign-in took too long, start again');
    const config = await this.discover();
    let claims: Record<string, unknown>;
    let issuer: string;
    let subject: string;
    try {
      const tokens = await client.authorizationCodeGrant(config, new URL(`${this.redirectUri()}${query}`), {
        expectedState: flow.state,
        expectedNonce: flow.nonce,
        pkceCodeVerifier: flow.verifier,
        idTokenExpected: true,
      });
      const idToken = tokens.claims()!;
      issuer = idToken.iss;
      subject = idToken.sub;
      // Many providers keep the ID token small and only give email and groups here.
      const userInfo = config.serverMetadata().userinfo_endpoint ? await client.fetchUserInfo(config, tokens.access_token, subject) : {};
      claims = { ...userInfo, ...idToken };
    } catch (error) {
      if (error instanceof client.AuthorizationResponseError && error.error === 'access_denied') {
        throw new OidcError('oidc_denied', 'The identity provider refused the sign-in');
      }
      explain('Sign-in could not be verified', error);
      throw new OidcError('oidc_failed', 'The identity provider answer could not be verified');
    }

    const settings = this.current();
    const raw = claims[settings.oidcGroupsClaim];
    const groups = new Set((Array.isArray(raw) ? raw : [raw]).filter((group): group is string => typeof group === 'string'));
    const allowed = splitGroups(settings.oidcAllowedGroups);
    const admin = settings.oidcAdminGroup ? groups.has(settings.oidcAdminGroup) : null;
    if (allowed.length > 0 && !admin && !allowed.some((group) => groups.has(group))) {
      throw new OidcError('oidc_not_allowed', 'This identity is not in a group allowed to use this instance');
    }
    const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
    return {
      identity: {
        issuer,
        subject,
        email: text(claims.email),
        emailVerified: claims.email_verified === true || claims.email_verified === 'true',
        name: text(claims.name) ?? text(claims.preferred_username),
        admin,
      },
      returnTo: flow.returnTo,
      linkUserId: flow.linkUserId,
    };
  }
}
