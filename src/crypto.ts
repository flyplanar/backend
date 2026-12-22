import {
  createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, scrypt, timingSafeEqual,
} from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}

/** Human-friendly code without look-alike characters, e.g. "K7QF-2MXA-9TRD". */
export function readableCode(groups = 3): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'; // 30 symbols
  const symbols: string[] = [];
  while (symbols.length < groups * 4) {
    const byte = randomBytes(1)[0]!;
    if (byte < 240) symbols.push(alphabet[byte % 30]!); // 240 = 8 × 30, so no symbol is favoured
  }
  return Array.from({ length: groups }, (_, i) => symbols.slice(i * 4, i * 4 + 4).join('')).join('-');
}

// OWASP scrypt profile that needs 32 MiB, which a small home server can afford.
const SCRYPT = { N: 2 ** 15, r: 8, p: 3 } as const;
const MAX_PARALLEL_HASHES = 2;
let running = 0;
const MAX_WAITING_HASHES = 30;
const waiting: (() => void)[] = [];

export class BusyError extends Error {
  override name = 'BusyError';
}

/**
 * Password hashing is slow on purpose: a short queue keeps a burst of sign-ins from exhausting memory.
 * `known` callers go first and are never turned away, so a flood of strangers does not keep people out.
 */
async function derive(password: string, salt: Buffer, params: { N: number; r: number; p: number }, length: number, known: boolean): Promise<Buffer> {
  if (running >= MAX_PARALLEL_HASHES) {
    if (!known && waiting.length >= MAX_WAITING_HASHES) throw new BusyError('Too many people are signing in, try again shortly');
    await new Promise<void>((next) => (known ? waiting.unshift(next) : waiting.push(next)));
  } else running += 1;
  try {
    return await new Promise<Buffer>((done, fail) => {
      scrypt(password.normalize('NFKC'), salt, length, { ...params, maxmem: 256 * params.N * params.r }, (error, key) =>
        error ? fail(error) : done(key));
    });
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  }
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, SCRYPT, 32, true);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

// Compared against when the account does not exist, so both cases take the same time.
let decoy: Promise<string> | undefined;

export async function verifyPassword(password: string, stored: string | null, known: boolean): Promise<boolean> {
  decoy ??= hashPassword(randomToken());
  const [scheme, N, r, p, salt, key] = (stored ?? (await decoy)).split('$');
  if (scheme !== 'scrypt' || !salt || !key) return false;
  const expected = Buffer.from(key, 'base64url');
  const actual = await derive(password, Buffer.from(salt, 'base64url'), { N: Number(N), r: Number(r), p: Number(p) }, expected.length, known);
  return timingSafeEqual(actual, expected) && stored !== null;
}

/** Authenticated encryption for secrets at rest and for the short-lived sign-in cookie. */
export class SecretBox {
  private readonly key: Buffer;

  constructor(master: string) {
    this.key = Buffer.from(hkdfSync('sha256', master, 'planar-backend', 'secret-box-v1', 32));
  }

  /** `purpose` is authenticated: a value sealed for one use cannot be opened for another. */
  seal(plain: string, purpose: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv).setAAD(Buffer.from(purpose));
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
  }

  open(sealed: string, purpose: string): string | null {
    try {
      const raw = Buffer.from(sealed, 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', this.key, raw.subarray(0, 12), { authTagLength: 16 })
        .setAAD(Buffer.from(purpose))
        .setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
    } catch {
      return null;
    }
  }
}

/** The configured key, or one generated once and kept next to the database. */
export function loadMasterKey(dataDir: string, configured: string | null): string {
  if (configured) return configured;
  const file = join(dataDir, 'secret.key');
  if (!existsSync(file)) writeFileSync(file, `${randomToken(32)}\n`, { mode: 0o600, flag: 'wx' });
  chmodSync(file, 0o600);
  const key = readFileSync(file, 'utf8').trim();
  if (key.length < 32) throw new Error('secret.key is damaged');
  return key;
}
