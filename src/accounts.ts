import { randomUUID } from 'node:crypto';
import { hashPassword, randomToken, safeEqual, sha256, verifyPassword } from './crypto.ts';
import type { Database, Row } from './database.ts';

const DAY = 24 * 60 * 60 * 1000;
export const SESSION_IDLE_MS = 30 * DAY;
export const SESSION_MAX_MS = 180 * DAY;
const CONNECT_CODE_MS = 2 * 60 * 1000;
const SEEN_RESOLUTION_MS = 60 * 1000;
const EVENTS_KEPT = 2000;
/** The journal holds addresses and emails: no longer than looking back at an intrusion takes. */
const EVENTS_MAX_MS = 180 * DAY;
export const MIN_PASSWORD = 10;

export type Role = 'admin' | 'member';

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  disabled: boolean;
  hasPassword: boolean;
  oidcLinked: boolean;
  createdAt: number;
  lastLoginAt: number | null;
}

export interface Device {
  id: string;
  userId: string;
  name: string;
  createdAt: number;
  lastSeenAt: number | null;
  lastBackupAt: number | null;
}

export interface OidcIdentity {
  issuer: string;
  subject: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  /** Null when no administrator group is configured: roles are then managed in Planar. */
  admin: boolean | null;
}

export class AccountError extends Error {
  override name = 'AccountError';
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const EMAIL = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}$/;

export function normaliseEmail(value: string): string {
  const email = value.trim().toLowerCase();
  if (!EMAIL.test(email)) throw new AccountError('invalid_email', 'Enter a valid email address');
  return email;
}

export function cleanName(value: string, fallback: string, max = 80): string {
  return value.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, max) || fallback;
}

export function checkPassword(password: string): void {
  if (password.length < MIN_PASSWORD) throw new AccountError('weak_password', `Use at least ${MIN_PASSWORD} characters`);
  if (password.length > 200) throw new AccountError('weak_password', 'Use at most 200 characters');
  if (new Set(password).size < 5) throw new AccountError('weak_password', 'Use more different characters');
}

const toUser = (row: Row): User => ({
  id: String(row.id),
  email: String(row.email),
  name: String(row.name),
  role: row.role === 'admin' ? 'admin' : 'member',
  disabled: row.disabled === 1,
  hasPassword: row.password_hash !== null,
  oidcLinked: row.oidc_subject !== null,
  createdAt: Number(row.created_at),
  lastLoginAt: row.last_login_at === null ? null : Number(row.last_login_at),
});

const toDevice = (row: Row): Device => ({
  id: String(row.id),
  userId: String(row.user_id),
  name: String(row.name),
  createdAt: Number(row.created_at),
  lastSeenAt: row.last_seen_at === null ? null : Number(row.last_seen_at),
  lastBackupAt: row.last_backup_at === null ? null : Number(row.last_backup_at),
});

interface ConnectCode {
  userId: string;
  deviceName: string;
  challenge: string;
  expiresAt: number;
}

/** People, their browser sessions and their phones. Tokens are only ever stored as SHA-256 digests. */
export class Accounts {
  private readonly database: Database;
  private readonly now: () => number;
  /** One-time codes live two minutes: losing them on restart is harmless. */
  private readonly connectCodes = new Map<string, ConnectCode>();

  constructor(database: Database, now: () => number = Date.now) {
    this.database = database;
    this.now = now;
  }

  // People

  count(): number {
    return Number(this.database.get('SELECT COUNT(*) AS n FROM users')!.n);
  }

  list(): User[] {
    return this.database.all('SELECT * FROM users ORDER BY created_at').map(toUser);
  }

  find(id: string): User | null {
    const row = this.database.get('SELECT * FROM users WHERE id = ?', id);
    return row ? toUser(row) : null;
  }

  private findByEmail(email: string): (User & { passwordHash: string | null }) | null {
    const row = this.database.get('SELECT * FROM users WHERE email = ?', email);
    return row ? { ...toUser(row), passwordHash: row.password_hash as string | null } : null;
  }

  private insert(user: { email: string; name: string; role: Role; passwordHash: string | null; issuer?: string; subject?: string }): User {
    const id = randomUUID();
    if (this.findByEmail(user.email)) throw new AccountError('email_taken', 'This email address already has an account', 409);
    this.database.run(
      `INSERT INTO users (id, email, name, role, password_hash, oidc_issuer, oidc_subject, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id, user.email, user.name, user.role, user.passwordHash, user.issuer ?? null, user.subject ?? null, this.now(),
    );
    return this.find(id)!;
  }

  /** The very first account. The emptiness check and the insert share one transaction. */
  async createFirstAdmin(input: { email: string; name: string; password: string }): Promise<User> {
    const email = normaliseEmail(input.email);
    checkPassword(input.password);
    const passwordHash = await hashPassword(input.password);
    return this.database.transaction(() => {
      if (this.count() > 0) throw new AccountError('already_set_up', 'This instance is already set up', 409);
      return this.insert({ email, name: cleanName(input.name, email), role: 'admin', passwordHash });
    });
  }

  /** Without a password, the person joins on their first single sign-on with this verified email. */
  async create(input: { email: string; name: string; role: Role; password: string | null }): Promise<User> {
    const email = normaliseEmail(input.email);
    if (input.password !== null) checkPassword(input.password);
    const passwordHash = input.password === null ? null : await hashPassword(input.password);
    return this.insert({ email, name: cleanName(input.name, email), role: input.role, passwordHash });
  }

  private otherActiveAdmins(id: string): number {
    return Number(this.database.get("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND disabled = 0 AND id <> ?", id)!.n);
  }

  update(id: string, patch: { name?: string; role?: Role; disabled?: boolean }): User {
    return this.database.transaction(() => {
      const user = this.find(id);
      if (!user) throw new AccountError('user_not_found', 'This account no longer exists', 404);
      const next = {
        name: patch.name === undefined ? user.name : cleanName(patch.name, user.email),
        role: patch.role ?? user.role,
        disabled: patch.disabled ?? user.disabled,
      };
      const wasActiveAdmin = user.role === 'admin' && !user.disabled;
      if (wasActiveAdmin && (next.role !== 'admin' || next.disabled) && this.otherActiveAdmins(id) === 0) {
        throw new AccountError('last_admin', 'Keep at least one active administrator', 409);
      }
      this.database.run('UPDATE users SET name = ?, role = ?, disabled = ? WHERE id = ?', next.name, next.role, next.disabled ? 1 : 0, id);
      if (next.disabled) {
        this.database.run('DELETE FROM sessions WHERE user_id = ?', id);
        this.database.run('DELETE FROM watches WHERE user_id = ?', id);
      }
      return this.find(id)!;
    });
  }

  /** Erases the account with its flights, tracks, phones and watches. */
  remove(id: string): void {
    this.database.transaction(() => {
      const user = this.find(id);
      if (!user) throw new AccountError('user_not_found', 'This account no longer exists', 404);
      if (user.role === 'admin' && !user.disabled && this.otherActiveAdmins(id) === 0) {
        throw new AccountError('last_admin', 'Keep at least one active administrator', 409);
      }
      // The provider's monthly limit still needs the number of calls, not whose they were.
      this.database.run(`INSERT INTO provider_usage (day, user_id, calls) SELECT day, '', calls FROM provider_usage WHERE user_id = ?
        ON CONFLICT (day, user_id) DO UPDATE SET calls = calls + excluded.calls`, id);
      this.database.run('DELETE FROM provider_usage WHERE user_id = ?', id);
      this.database.run('DELETE FROM users WHERE id = ?', id);
    });
  }

  /** Null for a wrong email, a wrong password or a disabled account, without telling which. */
  async signInWithPassword(emailInput: string, password: string, known: boolean): Promise<User | null> {
    const user = this.findByEmail(emailInput.trim().toLowerCase());
    const valid = await verifyPassword(password, user?.passwordHash ?? null, known);
    return user && valid && !user.disabled ? this.find(user.id) : null;
  }

  async setPassword(id: string, password: string, keepSession?: string): Promise<void> {
    checkPassword(password);
    const passwordHash = await hashPassword(password);
    this.database.transaction(() => {
      this.database.run('UPDATE users SET password_hash = ? WHERE id = ?', passwordHash, id);
      this.database.run('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', id, keepSession ? sha256(keepSession) : '');
    });
  }

  async passwordMatches(id: string, password: string): Promise<boolean> {
    const row = this.database.get('SELECT password_hash FROM users WHERE id = ?', id);
    return verifyPassword(password, (row?.password_hash as string | null | undefined) ?? null, true);
  }

  /**
   * Finds or creates the account behind an OpenID Connect identity. An existing account is only
   * joined by email when an administrator prepared it for that (no password, no identity yet):
   * otherwise a provider that lets people pick their email could take over an account.
   */
  signInWithOidc(identity: OidcIdentity, autoCreate: boolean): User {
    return this.database.transaction(() => {
      const known = this.database.get('SELECT * FROM users WHERE oidc_issuer = ? AND oidc_subject = ?', identity.issuer, identity.subject);
      let user = known ? toUser(known) : null;
      if (!user) {
        const email = identity.email ? normaliseEmail(identity.email) : null;
        const sameEmail = email ? this.findByEmail(email) : null;
        if (sameEmail) {
          if (sameEmail.hasPassword || sameEmail.oidcLinked || !identity.emailVerified) {
            throw new AccountError('oidc_link_required', 'Sign in to the existing account first, then link single sign-on from Account', 409);
          }
          this.linkOidc(sameEmail.id, identity);
          user = this.find(sameEmail.id)!;
        } else {
          if (!autoCreate) throw new AccountError('oidc_no_account', 'No account matches this identity', 403);
          if (!email) throw new AccountError('oidc_no_email', 'The identity provider did not send an email address', 403);
          user = this.insert({
            email,
            name: cleanName(identity.name ?? '', email),
            role: identity.admin ? 'admin' : 'member',
            passwordHash: null,
            issuer: identity.issuer,
            subject: identity.subject,
          });
        }
      }
      if (user.disabled) throw new AccountError('account_disabled', 'This account is disabled', 403);
      if (identity.admin !== null) {
        const role: Role = identity.admin ? 'admin' : 'member';
        // Never lock everyone out because of a group change at the provider.
        if (role !== user.role && (role === 'admin' || this.otherActiveAdmins(user.id) > 0)) user = this.update(user.id, { role });
      }
      return user;
    });
  }

  linkOidc(userId: string, identity: Pick<OidcIdentity, 'issuer' | 'subject'>): void {
    this.database.transaction(() => {
      const owner = this.database.get('SELECT id FROM users WHERE oidc_issuer = ? AND oidc_subject = ?', identity.issuer, identity.subject);
      if (owner && owner.id !== userId) throw new AccountError('oidc_already_linked', 'This identity is linked to another account', 409);
      this.database.run('UPDATE users SET oidc_issuer = ?, oidc_subject = ? WHERE id = ?', identity.issuer, identity.subject, userId);
    });
  }

  unlinkOidc(userId: string): void {
    const user = this.find(userId);
    if (!user?.hasPassword) throw new AccountError('password_required', 'Set a password before removing single sign-on', 409);
    this.database.run('UPDATE users SET oidc_issuer = NULL, oidc_subject = NULL WHERE id = ?', userId);
  }

  // Browser sessions

  createSession(userId: string, method: 'password' | 'oidc' | 'setup', userAgent: string): string {
    const token = randomToken();
    const now = this.now();
    this.database.transaction(() => {
      this.database.run(
        'INSERT INTO sessions (token_hash, user_id, method, user_agent, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)',
        sha256(token), userId, method, cleanName(userAgent, 'Unknown browser', 300), now, now,
      );
      this.database.run('UPDATE users SET last_login_at = ? WHERE id = ?', now, userId);
    });
    return token;
  }

  sessionUser(token: string): User | null {
    const now = this.now();
    const row = this.database.get(
      `SELECT u.*, s.last_seen_at FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ? AND u.disabled = 0 AND s.last_seen_at > ? AND s.created_at > ?`,
      sha256(token), now - SESSION_IDLE_MS, now - SESSION_MAX_MS,
    );
    if (!row) return null;
    if (now - Number(row.last_seen_at) > SEEN_RESOLUTION_MS) {
      this.database.run('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?', now, sha256(token));
    }
    return toUser(row);
  }

  listSessions(userId: string, currentToken: string) {
    return this.database.all('SELECT * FROM sessions WHERE user_id = ? ORDER BY last_seen_at DESC', userId).map((row) => ({
      // A prefix of the digest is enough to name a session and is useless to sign in.
      id: String(row.token_hash).slice(0, 24),
      method: String(row.method),
      userAgent: String(row.user_agent),
      createdAt: Number(row.created_at),
      lastSeenAt: Number(row.last_seen_at),
      current: row.token_hash === sha256(currentToken),
    }));
  }

  removeSession(token: string): void {
    this.database.run('DELETE FROM sessions WHERE token_hash = ?', sha256(token));
  }

  removeSessionById(userId: string, id: string): boolean {
    return this.database.run('DELETE FROM sessions WHERE user_id = ? AND substr(token_hash, 1, 24) = ?', userId, id) > 0;
  }

  // Phones

  createConnectCode(userId: string, deviceName: string, challenge: string): string {
    const now = this.now();
    for (const [key, entry] of this.connectCodes) if (entry.expiresAt <= now || entry.userId === userId) this.connectCodes.delete(key);
    const code = randomToken();
    this.connectCodes.set(sha256(code), { userId, deviceName: cleanName(deviceName, 'Phone'), challenge, expiresAt: now + CONNECT_CODE_MS });
    return code;
  }

  /** The code is spent whatever the outcome, so it cannot be tried twice. */
  redeemConnectCode(code: string, challengeOfVerifier: string): { user: User; device: Device; token: string } | null {
    const key = sha256(code);
    const entry = this.connectCodes.get(key);
    this.connectCodes.delete(key);
    if (!entry || entry.expiresAt <= this.now() || !safeEqual(entry.challenge, challengeOfVerifier)) return null;
    const user = this.find(entry.userId);
    if (!user || user.disabled) return null;
    return { user, ...this.createDevice(user.id, entry.deviceName) };
  }

  createDevice(userId: string, name: string): { device: Device; token: string } {
    const { n } = this.database.get('SELECT COUNT(*) AS n FROM devices WHERE user_id = ?', userId)!;
    if (Number(n) >= 50) throw new AccountError('too_many_devices', 'Disconnect a phone you no longer use first', 409);
    const id = randomUUID();
    const token = `plnr_${randomToken()}`;
    this.database.run('INSERT INTO devices (id, user_id, name, token_hash, created_at) VALUES (?, ?, ?, ?, ?)',
      id, userId, cleanName(name, 'Phone'), sha256(token), this.now());
    return { device: toDevice(this.database.get('SELECT * FROM devices WHERE id = ?', id)!), token };
  }

  deviceByToken(token: string): { user: User; device: Device } | null {
    const row = this.database.get('SELECT * FROM devices WHERE token_hash = ?', sha256(token));
    if (!row) return null;
    const device = toDevice(row);
    const user = this.find(device.userId);
    if (!user || user.disabled) return null;
    const now = this.now();
    if (now - (device.lastSeenAt ?? 0) > SEEN_RESOLUTION_MS) this.database.run('UPDATE devices SET last_seen_at = ? WHERE id = ?', now, device.id);
    return { user, device };
  }

  listDevices(userId: string): Device[] {
    return this.database.all('SELECT * FROM devices WHERE user_id = ? ORDER BY created_at DESC', userId).map(toDevice);
  }

  removeDevice(userId: string, id: string): boolean {
    return this.database.run('DELETE FROM devices WHERE user_id = ? AND id = ?', userId, id) > 0;
  }

  // Activity

  record(kind: string, options: { userId?: string | null; detail?: string; ip?: string } = {}): void {
    const at = this.now();
    this.database.run('INSERT INTO events (at, kind, user_id, detail, ip) VALUES (?, ?, ?, ?, ?)',
      at, kind, options.userId ?? null, cleanName(options.detail ?? '', '', 300), options.ip ?? '');
    // One line per event, so tools such as fail2ban can follow refused sign-ins.
    console.log(JSON.stringify({ time: new Date(at).toISOString(), event: kind, ip: options.ip ?? '' }));
  }

  /** Whether this account already signed in from this address, so others cannot lock its owner out. */
  hasSignedInFrom(email: string, ip: string): boolean {
    return this.database.get(
      `SELECT 1 FROM events e JOIN users u ON u.id = e.user_id WHERE u.email = ? AND e.ip = ? AND e.kind IN ('login', 'setup') LIMIT 1`, email, ip) !== undefined;
  }

  listEvents(limit = 200) {
    return this.database.all(
      'SELECT e.*, u.name FROM events e LEFT JOIN users u ON u.id = e.user_id ORDER BY e.id DESC LIMIT ?', limit,
    ).map((row) => ({
      id: Number(row.id), at: Number(row.at), kind: String(row.kind), user: row.name as string | null, detail: String(row.detail), ip: String(row.ip),
    }));
  }

  purge(): void {
    const now = this.now();
    this.database.run('DELETE FROM sessions WHERE last_seen_at <= ? OR created_at <= ?', now - SESSION_IDLE_MS, now - SESSION_MAX_MS);
    this.database.run('DELETE FROM events WHERE id <= (SELECT MAX(id) FROM events) - ? OR at <= ?', EVENTS_KEPT, now - EVENTS_MAX_MS);
  }
}
