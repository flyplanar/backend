import { createPrivateKey, generateKeyPairSync, X509Certificate } from 'node:crypto';
import type { RequestListener } from 'node:http';
import { createServer, type Server } from 'node:https';
import { isIP, type Socket } from 'node:net';
import { createSecureContext } from 'node:tls';
import { AcmeError, issueCertificate, LETS_ENCRYPT } from './acme.ts';
import type { Config } from './config.ts';
import type { SecretBox } from './crypto.ts';
import type { Database } from './database.ts';
import { SettingError, type Settings, type SettingValues } from './settings.ts';

const HOUR = 60 * 60 * 1000;
const FORWARDED = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port', 'x-real-ip'];
// Names no public authority can vouch for.
const PRIVATE_NAME = /(?:^|\.)(?:localhost|local|lan|home|internal|intranet|corp|test|invalid|example|home\.arpa)$/;

export const publicHost = (publicUrl: string) => (publicUrl ? new URL(publicUrl).hostname.replace(/^\[|\]$/g, '') : '');
const covers = (certificate: X509Certificate, host: string) =>
  (isIP(host) ? certificate.checkIP(host) : certificate.checkHost(host)) !== undefined;

/** Reads a certificate and its key, or says which of the two is wrong and why. */
export function inspectCertificate(certificate: string, privateKey: string): X509Certificate {
  if (!certificate) throw new SettingError('httpsCertificate', 'is required to use your own certificate');
  if (!privateKey) throw new SettingError('httpsPrivateKey', 'is required to use your own certificate');
  let leaf: X509Certificate;
  try {
    leaf = new X509Certificate(certificate);
  } catch {
    throw new SettingError('httpsCertificate', 'is not a certificate in PEM format');
  }
  let matches: boolean;
  try {
    matches = leaf.checkPrivateKey(createPrivateKey(privateKey));
  } catch {
    throw new SettingError('httpsPrivateKey', /ENCRYPTED/.test(privateKey) ? 'is protected by a password' : 'is not a private key in PEM format');
  }
  if (!matches) throw new SettingError('httpsPrivateKey', 'does not belong to this certificate');
  try {
    createSecureContext({ cert: certificate, key: privateKey });
  } catch {
    throw new SettingError('httpsCertificate', 'cannot be used by this server');
  }
  return leaf;
}

/** Refuses a combination that could never work, before it is saved. */
export function checkHttps(next: SettingValues, now: number, publicAuthority: boolean): void {
  if (next.httpsMode === 'off') return;
  if (!next.publicUrl.startsWith('https:')) throw new SettingError('publicUrl', 'must use HTTPS');
  const host = publicHost(next.publicUrl);
  if (next.httpsMode === 'automatic') {
    if (isIP(host) || (publicAuthority && (!host.includes('.') || PRIVATE_NAME.test(host)))) {
      throw new SettingError('publicUrl', 'needs a public domain name for an automatic certificate');
    }
    return;
  }
  const leaf = inspectCertificate(next.httpsCertificate, next.httpsPrivateKey);
  if (leaf.validToDate.getTime() <= now) throw new SettingError('httpsCertificate', 'has expired');
  if (!covers(leaf, host)) throw new SettingError('httpsCertificate', 'was made for another address');
}

interface Pair { certificate: string; privateKey: string; leaf: X509Certificate }

export interface HttpsState {
  port: number;
  listening: boolean;
  /** A certificate is being requested. */
  busy: boolean;
  error: { code: string; message: string } | null;
  retryAt: number | null;
  certificate: { names: string[]; issuer: string; expiresAt: number } | null;
}

/**
 * Optional HTTPS, for instances without a reverse proxy. It listens on its own port next to the HTTP one,
 * so a wrong certificate never makes the settings unreachable.
 */
export class HttpsService {
  private readonly settings: Settings;
  private readonly database: Database;
  private readonly box: SecretBox;
  private readonly config: Config;
  private readonly now: () => number;
  private readonly issue: typeof issueCertificate;
  private readonly answers = new Map<string, string>();
  private readonly stopping = new AbortController();
  /** The certificate request under way, given up when the address or the mode changes. */
  private order: AbortController | null = null;
  private readonly sockets = new Set<Socket>();
  private handler: RequestListener | null = null;
  private server: Server | null = null;
  private listening = false;
  private current: Pair | null = null;
  private error: HttpsState['error'] = null;
  private busy = false;
  private timer: NodeJS.Timeout | null = null;
  private work: Promise<void> = Promise.resolve();

  constructor(settings: Settings, database: Database, box: SecretBox, config: Config, now: () => number, issue = issueCertificate) {
    this.settings = settings;
    this.database = database;
    this.box = box;
    this.config = config;
    this.now = now;
    this.issue = issue;
    settings.onChange((keys) => {
      if (keys.includes('httpsMode') || keys.includes('publicUrl')) this.order?.abort(new Error('The settings changed'));
      if (keys.some((key) => key.startsWith('https') || key === 'publicUrl')) void this.refresh();
    });
  }

  /** Whether visitors can safely be sent to HTTPS. */
  get ready(): boolean {
    const { current } = this;
    return this.settings.get('httpsMode') !== 'off' && this.listening && current !== null && current.leaf.validToDate.getTime() > this.now()
      && this.settings.get('publicUrl').startsWith('https:') && covers(current.leaf, publicHost(this.settings.get('publicUrl')));
  }

  /** How long browsers may insist on HTTPS: a day, and never longer than the certificate works. */
  get strictSeconds(): number {
    if (!this.settings.get('httpsRedirect') || !this.ready) return 0;
    return Math.min(24 * 60 * 60, Math.floor((this.current!.leaf.validToDate.getTime() - this.now()) / 1000));
  }

  get publicAuthority(): boolean {
    return this.config.acmeDirectory === LETS_ENCRYPT;
  }

  challenge(token: string): string | null {
    return this.answers.get(token) ?? null;
  }

  state(): HttpsState {
    const leaf = this.current?.leaf;
    const row = this.settings.get('httpsMode') === 'automatic' ? this.stored(publicHost(this.settings.get('publicUrl'))) : undefined;
    return {
      port: this.config.httpsPort,
      listening: this.listening,
      busy: this.busy,
      error: this.error,
      retryAt: this.error && row && Number(row.retry_at) > this.now() ? Number(row.retry_at) : null,
      certificate: leaf ? {
        names: (leaf.subjectAltName ?? '').split(', ').map((name) => name.replace(/^(?:DNS|IP Address):/, '')).filter(Boolean),
        issuer: /(?:^|\n)O=(.+)/.exec(leaf.issuer)?.[1] ?? /(?:^|\n)CN=(.+)/.exec(leaf.issuer)?.[1] ?? '',
        expiresAt: leaf.validToDate.getTime(),
      } : null,
    };
  }

  start(handler: RequestListener): Promise<void> {
    this.handler = handler;
    this.timer = setInterval(() => void this.refresh(), HOUR);
    this.timer.unref();
    return this.refresh();
  }

  /** One at a time: settings may change while a certificate is on its way. */
  refresh(force = false): Promise<void> {
    if (!this.handler || this.stopping.signal.aborted) return Promise.resolve();
    this.work = this.work.then(() => this.apply(force)).catch((error: unknown) => {
      if (this.stopping.signal.aborted) return;
      this.fail(error instanceof SettingError ? 'https_certificate_invalid' : 'https_failed', error);
    });
    return this.work;
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.stopping.abort(new Error('Shutting down'));
    await this.work;
    await this.close();
  }

  private fail(code: string, error: unknown): void {
    const message = error instanceof SettingError ? `${error.key} ${error.message}` : error instanceof Error ? error.message : String(error);
    this.error = { code, message };
    console.error(`HTTPS: ${message}`);
  }

  private async apply(force: boolean): Promise<void> {
    if (this.stopping.signal.aborted) return;
    const mode = this.settings.get('httpsMode');
    if (mode === 'off') {
      this.current = null;
      this.error = null;
      return this.close();
    }
    if (mode === 'own') {
      const certificate = this.settings.get('httpsCertificate');
      const privateKey = this.settings.get('httpsPrivateKey');
      const leaf = inspectCertificate(certificate, privateKey);
      this.error = null;
      if (!await this.use({ certificate, privateKey, leaf })) return;
      // It was right when it was saved. It keeps being served, so the page can still be opened by those who insist.
      if (leaf.validToDate.getTime() <= this.now()) this.fail('https_certificate_expired', new Error('The certificate has expired'));
      else if (!covers(leaf, publicHost(this.settings.get('publicUrl')))) this.fail('https_certificate_elsewhere', new Error('The certificate was made for another address'));
      return;
    }
    checkHttps({ httpsMode: mode, publicUrl: this.settings.get('publicUrl') } as SettingValues, this.now(), this.publicAuthority);
    await this.automatic(publicHost(this.settings.get('publicUrl')), force);
  }

  private stored(domain: string) {
    return this.database.get('SELECT * FROM certificates WHERE domain = ? AND directory = ?', domain, this.config.acmeDirectory);
  }

  private async automatic(domain: string, force: boolean): Promise<void> {
    const row = this.stored(domain);
    let pair: Pair | null = null;
    if (row?.certificate) {
      const privateKey = this.box.open(String(row.private_key), `certificate:${domain}`);
      // A key that no longer opens (new secret key) only means asking for another certificate.
      if (privateKey) pair = { certificate: String(row.certificate), privateKey, leaf: new X509Certificate(String(row.certificate)) };
    }
    const now = this.now();
    const usable = pair === null || pair.leaf.validToDate.getTime() <= now || await this.use(pair);
    if (pair) {
      const from = pair.leaf.validFromDate.getTime();
      const to = pair.leaf.validToDate.getTime();
      // Certificates get shorter every year: renew in the last third, whatever their life.
      if (now < to - (to - from) / 3) {
        if (usable) this.error = null;
        return;
      }
    }
    if (!force && Number(row?.retry_at ?? 0) > now) {
      // Kept in the database: after a restart, the page still says what went wrong.
      if (usable && row?.error) this.error = JSON.parse(String(row.error)) as HttpsState['error'];
      return;
    }

    this.busy = true;
    const order = new AbortController();
    this.order = order;
    const signal = AbortSignal.any([this.stopping.signal, order.signal]);
    try {
      const { certificate, privateKey } = await this.issue({
        directory: this.config.acmeDirectory,
        accountKey: createPrivateKey(this.accountKey()),
        domain,
        signal,
        publish: (token, answer) => {
          if (answer === null) this.answers.delete(token);
          else this.answers.set(token, answer);
        },
      });
      const leaf = inspectCertificate(certificate, privateKey);
      this.database.run(
        `INSERT INTO certificates (domain, directory, certificate, private_key, failures, retry_at) VALUES (?, ?, ?, ?, 0, 0)
         ON CONFLICT (domain, directory) DO UPDATE SET certificate = excluded.certificate, private_key = excluded.private_key, failures = 0, retry_at = 0, error = NULL`,
        domain, this.config.acmeDirectory, certificate, this.box.seal(privateKey, `certificate:${domain}`));
      this.error = null;
      console.log(`HTTPS: new certificate for ${domain}, valid until ${leaf.validToDate.toISOString().slice(0, 10)}`);
      await this.use({ certificate, privateKey, leaf });
    } catch (error) {
      if (signal.aborted) return;
      const failures = Number(row?.failures ?? 0) + 1;
      // Authorities block those who insist. The wait is stored, so restarting does not reset it.
      const wait = Math.max(Math.min(2 ** (failures - 1), 24) * HOUR, error instanceof AcmeError ? (error.retryAfterMs ?? 0) : 0);
      this.fail(error instanceof AcmeError ? error.code : 'https_failed', error);
      this.database.run(
        `INSERT INTO certificates (domain, directory, failures, retry_at, error) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (domain, directory) DO UPDATE SET failures = excluded.failures, retry_at = excluded.retry_at, error = excluded.error`,
        domain, this.config.acmeDirectory, failures, this.now() + wait, JSON.stringify(this.error));
    } finally {
      this.order = null;
      this.busy = false;
    }
  }

  private accountKey(): string {
    const { acmeDirectory } = this.config;
    const row = this.database.get('SELECT private_key FROM acme_accounts WHERE directory = ?', acmeDirectory);
    const saved = row && this.box.open(String(row.private_key), `acme:${acmeDirectory}`);
    if (saved) return saved;
    const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
    this.database.run('INSERT OR REPLACE INTO acme_accounts (directory, private_key) VALUES (?, ?)', acmeDirectory, this.box.seal(key, `acme:${acmeDirectory}`));
    return key;
  }

  /** Serves this certificate. False when the port cannot be opened, which is then the reported error. */
  private async use(pair: Pair): Promise<boolean> {
    const context = { cert: pair.certificate, key: pair.privateKey, minVersion: 'TLSv1.2' as const };
    this.current = pair;
    if (this.server) {
      this.server.setSecureContext(context);
      return true;
    }
    const handler = this.handler!;
    const server = createServer({
      ...context, requestTimeout: 2 * 60_000, headersTimeout: 15_000, connectionsCheckingInterval: 5000, handshakeTimeout: 15_000, keepAliveTimeout: 72_000,
    }, (request, response) => {
      // Visitors reach this port directly: what they claim about a proxy is not to be believed.
      for (const name of FORWARDED) delete request.headers[name];
      handler(request, response);
    });
    server.maxConnections = 1000;
    server.on('connection', (socket) => {
      this.sockets.add(socket);
      socket.once('close', () => this.sockets.delete(socket));
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen({ host: this.config.host, port: this.config.httpsPort }, () => {
          server.off('error', reject);
          resolve();
        });
      });
    } catch (error) {
      this.fail('https_port_unavailable', error);
      return false;
    }
    server.on('error', (error) => this.fail('https_failed', error));
    this.server = server;
    this.listening = true;
    console.log(`HTTPS: listening on port ${this.config.httpsPort}`);
    return true;
  }

  private async close(): Promise<void> {
    const { server } = this;
    if (!server) return;
    this.server = null;
    this.listening = false;
    await new Promise<void>((resolve) => {
      // The answer that turned HTTPS off may still be on its way.
      const timer = setTimeout(() => {
        server.closeAllConnections();
        // The server does not count those that never finished their handshake.
        for (const socket of this.sockets) socket.destroy();
      }, 3000);
      server.close(() => { clearTimeout(timer); resolve(); });
      server.closeIdleConnections();
    });
  }
}
