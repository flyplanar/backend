import type { SecretBox } from './crypto.ts';
import type { Database } from './database.ts';

interface Definition {
  type: 'string' | 'secret' | 'boolean' | 'integer' | 'choice';
  default: string | number | boolean;
  min?: number;
  max?: number;
  choices?: readonly string[];
  maxLength?: number;
  /** Text in PEM format: line breaks are kept. */
  pem?: boolean;
}

/** Every setting of the instance. Each can be forced from the environment: publicUrl is PLANAR_PUBLIC_URL. */
export const DEFINITIONS = {
  instanceName: { type: 'string', default: 'Planar', maxLength: 60 },
  publicUrl: { type: 'string', default: '', maxLength: 300 },

  /** `off` leaves HTTPS to a reverse proxy. */
  httpsMode: { type: 'choice', default: 'off', choices: ['off', 'automatic', 'own'] },
  httpsCertificate: { type: 'secret', default: '', maxLength: 30_000, pem: true },
  httpsPrivateKey: { type: 'secret', default: '', maxLength: 20_000, pem: true },
  /** Sends plain HTTP visitors to publicUrl. */
  httpsRedirect: { type: 'boolean', default: false },

  statusProvider: { type: 'choice', default: 'aerodatabox', choices: ['aerodatabox', 'flightaware', 'airlabs'] },
  /** Asks the other providers with a saved key when the selected one has no answer. */
  statusFallback: { type: 'boolean', default: false },
  aerodataboxKey: { type: 'secret', default: '', maxLength: 300 },
  aerodataboxGateway: { type: 'choice', default: 'rapidapi', choices: ['rapidapi', 'apimarket', 'direct'] },
  flightawareKey: { type: 'secret', default: '', maxLength: 300 },
  airlabsKey: { type: 'secret', default: '', maxLength: 300 },
  /** 0 means no limit. The default is a conservative shared limit for the instance. */
  providerMonthlyCalls: { type: 'integer', default: 200, min: 0, max: 1_000_000 },
  providerDailyCallsPerUser: { type: 'integer', default: 30, min: 0, max: 100_000 },
  watchLimitPerDevice: { type: 'integer', default: 20, min: 1, max: 1000 },
  watchLimitTotal: { type: 'integer', default: 1000, min: 1, max: 100_000 },

  backupEnabled: { type: 'boolean', default: true },
  /** Per account, 0 means no limit. */
  backupQuotaMb: { type: 'integer', default: 2048, min: 0, max: 10_000_000 },
  trashDays: { type: 'integer', default: 30, min: 1, max: 3650 },
  /** Daily copies of the database kept in the data directory, 0 to turn them off. */
  snapshotKeep: { type: 'integer', default: 3, min: 0, max: 30 },

  passwordLogin: { type: 'boolean', default: true },
  oidcEnabled: { type: 'boolean', default: false },
  oidcIssuer: { type: 'string', default: '', maxLength: 300 },
  oidcClientId: { type: 'string', default: '', maxLength: 300 },
  oidcClientSecret: { type: 'secret', default: '', maxLength: 1000 },
  oidcTokenAuth: { type: 'choice', default: 'basic', choices: ['basic', 'post'] },
  oidcScopes: { type: 'string', default: 'openid profile email', maxLength: 300 },
  oidcLabel: { type: 'string', default: '', maxLength: 60 },
  oidcAutoCreate: { type: 'boolean', default: false },
  oidcGroupsClaim: { type: 'string', default: 'groups', maxLength: 100 },
  oidcAllowedGroups: { type: 'string', default: '', maxLength: 1000 },
  oidcAdminGroup: { type: 'string', default: '', maxLength: 200 },
} as const satisfies Record<string, Definition>;

export type SettingKey = keyof typeof DEFINITIONS;
type ValueOf<D extends Definition> = D['type'] extends 'boolean' ? boolean
  : D['type'] extends 'integer' ? number
  : D extends { choices: readonly (infer C)[] } ? C
  : string;
export type SettingValues = { -readonly [K in SettingKey]: ValueOf<(typeof DEFINITIONS)[K]> };

export class SettingError extends Error {
  override name = 'SettingError';
  readonly key: string;
  constructor(key: string, message: string) {
    super(message);
    this.key = key;
  }
}

export const environmentName = (key: string) => `PLANAR_${key.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`;
const isKey = (key: string): key is SettingKey => Object.hasOwn(DEFINITIONS, key);

function validate(key: SettingKey, value: unknown): string | number | boolean {
  const definition: Definition = DEFINITIONS[key];
  switch (definition.type) {
    case 'boolean':
      if (typeof value !== 'boolean') throw new SettingError(key, 'must be true or false');
      return value;
    case 'integer':
      if (typeof value !== 'number' || !Number.isInteger(value) || value < definition.min! || value > definition.max!) {
        throw new SettingError(key, `must be a whole number from ${definition.min} to ${definition.max}`);
      }
      return value;
    case 'choice':
      if (typeof value !== 'string' || !definition.choices!.includes(value)) {
        throw new SettingError(key, `must be one of ${definition.choices!.join(', ')}`);
      }
      return value;
    default: {
      if (typeof value !== 'string') throw new SettingError(key, 'must be text');
      // One-line environment files write line breaks as \\n.
      const text = definition.pem ? value.replace(/\r\n?|\\n/g, '\n').trim() : value.trim();
      if (text.length > definition.maxLength!) throw new SettingError(key, `must be ${definition.maxLength} characters or fewer`);
      if (/[\u0000-\u001f\u007f]/.test(definition.pem ? text.replaceAll('\n', '') : text)) throw new SettingError(key, 'contains invalid characters');
      if (key === 'publicUrl' || key === 'oidcIssuer') return text && normaliseUrl(key, text);
      if (key === 'instanceName' && !text) throw new SettingError(key, 'is required');
      if (key === 'oidcScopes' && !text.split(/\s+/).includes('openid')) throw new SettingError(key, 'must include openid');
      return text;
    }
  }
}

function normaliseUrl(key: 'publicUrl' | 'oidcIssuer', text: string): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new SettingError(key, 'must be a full address such as https://planar.example.org');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new SettingError(key, 'must be a plain web address, without credentials or query');
  }
  if (key === 'publicUrl') {
    if (url.pathname !== '/') throw new SettingError(key, 'cannot contain a path');
    return url.origin;
  }
  // The issuer is compared character by character by OpenID Connect: keep it as typed.
  return text;
}

export class Settings {
  private readonly database: Database;
  private readonly box: SecretBox;
  private readonly values: SettingValues;
  private readonly locked = new Set<SettingKey>();
  private readonly listeners: ((keys: SettingKey[]) => void)[] = [];

  constructor(database: Database, box: SecretBox, env: NodeJS.ProcessEnv = {}) {
    this.database = database;
    this.box = box;
    const values: Record<string, unknown> = {};
    for (const [key, definition] of Object.entries(DEFINITIONS)) values[key] = definition.default;
    for (const row of database.all('SELECT key, value FROM settings')) {
      const key = String(row.key);
      if (!isKey(key)) continue;
      const stored = JSON.parse(String(row.value)) as unknown;
      if (DEFINITIONS[key].type !== 'secret') {
        values[key] = stored;
        continue;
      }
      const plain = box.open(String(stored), `setting:${key}`);
      if (plain === null) console.error(`The saved ${key} cannot be decrypted with the current secret key; enter it again`);
      else values[key] = plain;
    }
    for (const key of Object.keys(DEFINITIONS) as SettingKey[]) {
      const raw = env[environmentName(key)]?.trim();
      if (raw === undefined || raw === '') continue;
      const { type } = DEFINITIONS[key];
      const parsed = type === 'boolean' ? { true: true, false: false }[raw.toLowerCase()] : type === 'integer' ? Number(raw) : raw;
      try {
        values[key] = validate(key, parsed);
      } catch (error) {
        throw new Error(`${environmentName(key)} ${(error as Error).message}`);
      }
      this.locked.add(key);
    }
    this.values = values as SettingValues;
  }

  get<K extends SettingKey>(key: K): SettingValues[K] {
    return this.values[key];
  }

  onChange(listener: (keys: SettingKey[]) => void): void {
    this.listeners.push(listener);
  }

  /** Whether the environment decides this setting. */
  isLocked(key: SettingKey): boolean {
    return this.locked.has(key);
  }

  /** Validates a partial update against the result it would give, without applying it. */
  preview(patch: Record<string, unknown>): { next: SettingValues; changed: SettingKey[] } {
    const next = { ...this.values } as Record<string, unknown>;
    const changed: SettingKey[] = [];
    for (const [key, value] of Object.entries(patch)) {
      if (!isKey(key)) throw new SettingError(key, 'is not a setting');
      const valid = validate(key, value);
      if (valid === this.values[key]) continue;
      if (this.locked.has(key)) throw new SettingError(key, `is set by ${environmentName(key)}`);
      next[key] = valid;
      changed.push(key);
    }
    return { next: next as SettingValues, changed };
  }

  update(patch: Record<string, unknown>): SettingKey[] {
    const { next, changed } = this.preview(patch);
    this.database.transaction(() => {
      for (const key of changed) {
        const value = DEFINITIONS[key].type === 'secret' ? this.box.seal(String(next[key]), `setting:${key}`) : next[key];
        this.database.run(
          'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
          key,
          JSON.stringify(value),
        );
      }
    });
    Object.assign(this.values, next);
    if (changed.length) for (const listener of this.listeners) listener(changed);
    return changed;
  }

  /** For the web interface: secrets are never sent back, only whether one is saved. */
  describe(): { values: Record<string, unknown>; secrets: Record<string, boolean>; locked: Record<string, string> } {
    const values: Record<string, unknown> = {};
    const secrets: Record<string, boolean> = {};
    for (const key of Object.keys(DEFINITIONS) as SettingKey[]) {
      if (DEFINITIONS[key].type === 'secret') secrets[key] = this.values[key] !== '';
      else values[key] = this.values[key];
    }
    return { values, secrets, locked: Object.fromEntries([...this.locked].map((key) => [key, environmentName(key)])) };
  }
}
