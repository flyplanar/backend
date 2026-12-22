import { createHash, createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';

/**
 * The part of ACME (RFC 8555) one instance needs: a certificate for one name, proven over HTTP.
 * Written on node:crypto alone, so HTTPS adds no dependency.
 */

export const LETS_ENCRYPT = 'https://acme-v02.api.letsencrypt.org/directory';

export class AcmeError extends Error {
  override name = 'AcmeError';
  readonly code: 'https_ca_unreachable' | 'https_domain_unreachable' | 'https_domain_dns' | 'https_domain_elsewhere' | 'https_rate_limited' | 'https_refused';
  readonly retryAfterMs: number | null;
  constructor(code: AcmeError['code'], message: string, retryAfterMs: number | null = null) {
    super(message);
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

interface Problem { type?: unknown; detail?: unknown }

/** Turns the authority's "problem document" into something the settings page can explain. */
function problemError(problem: Problem | undefined, retryAfterMs: number | null = null): AcmeError {
  const type = String(problem?.type ?? '').split(':').at(-1);
  const detail = String(problem?.detail ?? 'The certificate authority gave no reason').slice(0, 500);
  const code = type === 'connection' || type === 'tls' ? 'https_domain_unreachable'
    : type === 'dns' ? 'https_domain_dns'
    : type === 'unauthorized' || type === 'incorrectResponse' ? 'https_domain_elsewhere'
    : type === 'rateLimited' ? 'https_rate_limited'
    : 'https_refused';
  return new AcmeError(code, detail, retryAfterMs);
}

const base64url = (value: string | Buffer) => Buffer.from(value).toString('base64url');
const publicJwk = (key: KeyObject) => {
  const { crv, kty, x, y } = createPublicKey(key).export({ format: 'jwk' });
  // This order is the one RFC 7638 hashes.
  return { crv, kty, x, y };
};

// Certificate request, in DER

const der = (tag: number, ...parts: Buffer[]): Buffer => {
  const content = Buffer.concat(parts);
  const size = content.length;
  const length = size < 0x80 ? [size] : size < 0x100 ? [0x81, size] : [0x82, size >> 8, size & 0xff];
  return Buffer.concat([Buffer.from([tag, ...length]), content]);
};
const SEQUENCE = 0x30;
const SET = 0x31;
const oid = (hex: string) => der(0x06, Buffer.from(hex, 'hex'));
const EXTENSION_REQUEST = oid('2a864886f70d01090e');
const SUBJECT_ALT_NAME = oid('551d11');
const ECDSA_WITH_SHA256 = oid('2a8648ce3d040302');

export function certificateRequest(domain: string, key: KeyObject): Buffer {
  const names = der(SEQUENCE, der(0x82, Buffer.from(domain, 'ascii')));
  const extensions = der(SEQUENCE, der(SEQUENCE, SUBJECT_ALT_NAME, der(0x04, names)));
  const info = der(SEQUENCE,
    der(0x02, Buffer.from([0])),
    der(SEQUENCE),
    createPublicKey(key).export({ format: 'der', type: 'spki' }),
    der(0xa0, der(SEQUENCE, EXTENSION_REQUEST, der(SET, extensions))));
  return der(SEQUENCE, info, der(SEQUENCE, ECDSA_WITH_SHA256), der(0x03, Buffer.from([0]), sign('sha256', info, key)));
}

export interface IssueOptions {
  directory: string;
  accountKey: KeyObject;
  domain: string;
  /** Publishes what `/.well-known/acme-challenge/<token>` must answer, or withdraws it (null). */
  publish: (token: string, answer: string | null) => void;
  signal: AbortSignal;
  fetcher?: typeof fetch;
  pollMs?: number;
}

const REQUEST_MS = 30_000;
const POLLS = 40;

/** Orders a certificate. Creating the account accepts the terms of the authority: the settings page says so. */
export async function issueCertificate(options: IssueOptions): Promise<{ certificate: string; privateKey: string }> {
  const { accountKey, domain, publish, signal, fetcher = fetch, pollMs = 2000 } = options;
  const jwk = publicJwk(accountKey);
  let nonce: string | null = null;
  let account: string | null = null;

  const call = async (url: string, init: RequestInit = {}): Promise<Response> => {
    let response: Response;
    try {
      response = await fetcher(url, { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]) });
    } catch (error) {
      signal.throwIfAborted();
      const reason = error instanceof Error ? ((error.cause as Error | undefined)?.message ?? error.message) : String(error);
      throw new AcmeError('https_ca_unreachable', reason);
    }
    nonce = response.headers.get('replay-nonce') ?? nonce;
    return response;
  };
  const object = async (response: Response) => {
    try {
      return (await response.json()) as Record<string, unknown>;
    } catch {
      throw new AcmeError('https_ca_unreachable', `Unexpected answer (HTTP ${response.status})`);
    }
  };
  const retryAfter = (response: Response): number | null => {
    const value = response.headers.get('retry-after');
    if (!value) return null;
    const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  };

  const directoryAnswer = await call(options.directory);
  if (!directoryAnswer.ok) throw new AcmeError('https_ca_unreachable', `Unexpected answer (HTTP ${directoryAnswer.status})`);
  const directory = (await object(directoryAnswer)) as Record<'newNonce' | 'newAccount' | 'newOrder', string>;

  /** Every request is signed. An undefined payload reads the resource. */
  const post = async (url: string, payload?: object): Promise<Response> => {
    for (let attempt = 0; ; attempt += 1) {
      if (!nonce) await call(directory.newNonce, { method: 'HEAD' });
      const header = base64url(JSON.stringify({ alg: 'ES256', nonce, url, ...(account ? { kid: account } : { jwk }) }));
      const body = payload === undefined ? '' : base64url(JSON.stringify(payload));
      const signature = sign('sha256', Buffer.from(`${header}.${body}`), { key: accountKey, dsaEncoding: 'ieee-p1363' });
      nonce = null;
      const response = await call(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/jose+json' },
        body: JSON.stringify({ protected: header, payload: body, signature: base64url(signature) }),
      });
      if (response.ok) return response;
      const problem = (await object(response)) as Problem;
      // Nonces may be refused at any time: the authority just gave a fresh one.
      if (String(problem.type).endsWith(':badNonce') && attempt < 3) continue;
      throw problemError(problem, retryAfter(response));
    }
  };
  const pause = (ms: number) => new Promise<void>((resolve, reject) => {
    const stop = () => { clearTimeout(timer); reject(signal.reason as Error); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });
  const settle = async (url: string, waiting: string[]): Promise<Record<string, unknown>> => {
    for (let poll = 0; poll < POLLS; poll += 1) {
      const response = await post(url);
      const value = await object(response);
      if (!waiting.includes(String(value.status))) return value;
      await pause(Math.min(retryAfter(response) ?? pollMs, 15_000));
    }
    throw new AcmeError('https_ca_unreachable', 'The certificate authority took too long');
  };

  const registered = await post(directory.newAccount, { termsOfServiceAgreed: true });
  account = registered.headers.get('location');

  const ordered = await post(directory.newOrder, { identifiers: [{ type: 'dns', value: domain }] });
  const orderUrl = ordered.headers.get('location')!;
  const order = (await object(ordered)) as { authorizations: string[]; finalize: string };

  for (const url of order.authorizations) {
    const authorization = await object(await post(url));
    if (authorization.status === 'valid') continue;
    const challenge = (authorization.challenges as { type: string; url: string; token: string }[]).find((c) => c.type === 'http-01');
    if (!challenge) throw new AcmeError('https_refused', 'The certificate authority does not offer HTTP validation');
    publish(challenge.token, `${challenge.token}.${createHash('sha256').update(JSON.stringify(jwk)).digest('base64url')}`);
    try {
      await post(challenge.url, {});
      const result = await settle(url, ['pending', 'processing']);
      if (result.status !== 'valid') {
        const failed = (result.challenges as { error?: Problem }[] | undefined)?.find((c) => c.error);
        throw problemError(failed?.error);
      }
    } finally {
      publish(challenge.token, null);
    }
  }

  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  await post(order.finalize, { csr: base64url(certificateRequest(domain, privateKey)) });
  const done = await settle(orderUrl, ['pending', 'ready', 'processing']);
  if (done.status !== 'valid') throw problemError(done.error as Problem | undefined);
  const certificate = await (await post(String(done.certificate))).text();
  return { certificate, privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString() };
}
