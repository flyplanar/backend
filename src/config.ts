import { resolve } from 'node:path';

/** What must be known before the database opens. Everything else is a setting (see settings.ts). */
export interface Config {
  host: string;
  port: number;
  dataDir: string;
  /** Fastify `trustProxy`: false, or the number of reverse proxies in front of the server. */
  trustProxy: false | number;
  /** Encrypts stored secrets. Null: a key file is created in the data directory. */
  secretKey: string | null;
  /** Fixed first-run code. Null: a random one is printed in the log. */
  setupCode: string | null;
  /** Way back in when single sign-on is broken and password sign-in was turned off. */
  forcePasswordLogin: boolean;
  /** Accept an http:// issuer. For tests on a private network only. */
  oidcAllowHttp: boolean;
  webDir: string;
}

const flag = (value: string | undefined) => /^(1|true|yes)$/i.test(value?.trim() ?? '');

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT?.trim() || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('PORT must be a valid TCP port');

  const hops = Number(env.PLANAR_TRUST_PROXY?.trim() || 0);
  if (!Number.isInteger(hops) || hops < 0 || hops > 10) {
    throw new Error('PLANAR_TRUST_PROXY must be the number of reverse proxies in front of Planar (0 to 10)');
  }
  const secretKey = env.PLANAR_SECRET_KEY?.trim() || null;
  if (secretKey && secretKey.length < 32) throw new Error('PLANAR_SECRET_KEY must contain at least 32 characters');
  const setupCode = env.PLANAR_SETUP_CODE?.trim() || null;
  if (setupCode && setupCode.length < 8) throw new Error('PLANAR_SETUP_CODE must contain at least 8 characters');

  return {
    host: env.HOST?.trim() || '0.0.0.0',
    port,
    dataDir: resolve(env.PLANAR_DATA_DIR?.trim() || './data'),
    trustProxy: hops === 0 ? false : hops,
    secretKey,
    setupCode,
    forcePasswordLogin: flag(env.PLANAR_FORCE_PASSWORD_LOGIN),
    oidcAllowHttp: flag(env.PLANAR_OIDC_ALLOW_HTTP),
    webDir: resolve(import.meta.dirname, '../web/dist'),
  };
}
