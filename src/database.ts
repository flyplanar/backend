import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

export type Row = Record<string, unknown>;

/** Each entry migrates from version i to i + 1. Never edit a released migration: append. */
const MIGRATIONS: readonly string[] = [
  `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;

   CREATE TABLE users (
     id TEXT PRIMARY KEY,
     email TEXT NOT NULL COLLATE NOCASE UNIQUE,
     name TEXT NOT NULL,
     role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
     password_hash TEXT,
     oidc_issuer TEXT,
     oidc_subject TEXT,
     disabled INTEGER NOT NULL DEFAULT 0,
     created_at INTEGER NOT NULL,
     last_login_at INTEGER
   ) STRICT;
   CREATE UNIQUE INDEX users_oidc ON users (oidc_issuer, oidc_subject) WHERE oidc_subject IS NOT NULL;

   CREATE TABLE sessions (
     token_hash TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     method TEXT NOT NULL,
     user_agent TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     last_seen_at INTEGER NOT NULL
   ) STRICT;
   CREATE INDEX sessions_user ON sessions (user_id);

   CREATE TABLE devices (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     token_hash TEXT NOT NULL UNIQUE,
     created_at INTEGER NOT NULL,
     last_seen_at INTEGER,
     last_backup_at INTEGER
   ) STRICT;
   CREATE INDEX devices_user ON devices (user_id);

   CREATE TABLE events (
     id INTEGER PRIMARY KEY,
     at INTEGER NOT NULL,
     kind TEXT NOT NULL,
     user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
     detail TEXT NOT NULL,
     ip TEXT NOT NULL
   ) STRICT;

   CREATE TABLE backup_flights (
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     id TEXT NOT NULL,
     revision TEXT NOT NULL,
     data TEXT NOT NULL,
     bytes INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     deleted_at INTEGER,
     PRIMARY KEY (user_id, id)
   ) STRICT;
   CREATE INDEX backup_flights_deleted ON backup_flights (deleted_at) WHERE deleted_at IS NOT NULL;

   CREATE TABLE backup_tracks (
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     id TEXT NOT NULL,
     revision TEXT NOT NULL,
     flight_id TEXT,
     started_at INTEGER NOT NULL,
     ended_at INTEGER NOT NULL,
     summary TEXT,
     simulated INTEGER NOT NULL,
     point_count INTEGER NOT NULL,
     preview TEXT NOT NULL,
     bytes INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     deleted_at INTEGER,
     body BLOB NOT NULL,
     PRIMARY KEY (user_id, id)
   ) STRICT;
   CREATE INDEX backup_tracks_deleted ON backup_tracks (deleted_at) WHERE deleted_at IS NOT NULL;
   -- Ids of erased records, so a phone that still holds one does not send it back.
   CREATE TABLE backup_erased (
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     kind TEXT NOT NULL CHECK (kind IN ('flights', 'tracks')),
     id TEXT NOT NULL,
     revision TEXT NOT NULL,
     erased_at INTEGER NOT NULL,
     PRIMARY KEY (user_id, kind, id)
   ) STRICT, WITHOUT ROWID;

   CREATE TABLE status_cache (
     cache_key TEXT PRIMARY KEY,
     response_json TEXT,
     cached_at INTEGER NOT NULL
   ) STRICT;
   CREATE INDEX status_cache_cached_at ON status_cache (cached_at);

   CREATE TABLE provider_usage (
     day TEXT NOT NULL,
     user_id TEXT NOT NULL,
     calls INTEGER NOT NULL,
     PRIMARY KEY (day, user_id)
   ) STRICT;

   CREATE TABLE watches (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
     number TEXT NOT NULL,
     date TEXT NOT NULL,
     from_code TEXT NOT NULL,
     to_code TEXT NOT NULL,
     expo_push_token TEXT NOT NULL,
     locale TEXT NOT NULL CHECK (locale IN ('en', 'fr')),
     checkpoints_json TEXT NOT NULL,
     next_check_index INTEGER NOT NULL,
     next_check_at INTEGER NOT NULL,
     snapshot_json TEXT,
     snapshot_at INTEGER,
     notified_json TEXT,
     notified_at INTEGER,
     failure_count INTEGER NOT NULL DEFAULT 0,
     follow_ups INTEGER NOT NULL DEFAULT 0,
     expires_at INTEGER NOT NULL,
     created_at INTEGER NOT NULL
   ) STRICT;
   CREATE UNIQUE INDEX watches_identity ON watches (user_id, number, date, from_code, to_code, expo_push_token);
   CREATE INDEX watches_next_check_at ON watches (next_check_at);
   CREATE INDEX watches_push_token ON watches (expo_push_token);
   CREATE INDEX watches_expires_at ON watches (expires_at);`,

  // Automatic HTTPS certificates. Private keys are sealed.
  `CREATE TABLE certificates (
     domain TEXT NOT NULL,
     directory TEXT NOT NULL,
     certificate TEXT,
     private_key TEXT,
     failures INTEGER NOT NULL DEFAULT 0,
     retry_at INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (domain, directory)
   ) STRICT;
   CREATE TABLE acme_accounts (directory TEXT PRIMARY KEY, private_key TEXT NOT NULL) STRICT;`,

  // Why the last certificate request failed, as shown in the settings.
  'ALTER TABLE certificates ADD COLUMN error TEXT;',
];

/** Thin layer over node:sqlite: prepared statement cache, migrations and nested-safe transactions. */
export class Database {
  readonly raw: DatabaseSync;
  private readonly statements = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  private inTransaction = false;

  constructor(path: string) {
    this.raw = new DatabaseSync(path);
    this.raw.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;');
    const version = Number((this.raw.prepare('PRAGMA user_version').get() as Row).user_version);
    if (version > MIGRATIONS.length) throw new Error('This database was created by a newer version of Planar');
    for (let next = version; next < MIGRATIONS.length; next += 1) {
      this.transaction(() => {
        this.raw.exec(MIGRATIONS[next]!);
        this.raw.exec(`PRAGMA user_version = ${next + 1}`);
      });
    }
  }

  private prepare(sql: string) {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.raw.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  get(sql: string, ...params: SQLInputValue[]): Row | undefined {
    return this.prepare(sql).get(...params) as Row | undefined;
  }

  all(sql: string, ...params: SQLInputValue[]): Row[] {
    return this.prepare(sql).all(...params) as Row[];
  }

  /** Number of rows changed. */
  run(sql: string, ...params: SQLInputValue[]): number {
    return Number(this.prepare(sql).run(...params).changes);
  }

  /** Synchronous on purpose: nothing else can run on the connection in the middle. */
  transaction<T>(task: () => T): T {
    if (this.inTransaction) return task();
    this.raw.exec('BEGIN IMMEDIATE');
    this.inTransaction = true;
    try {
      const result = task();
      this.raw.exec('COMMIT');
      return result;
    } catch (error) {
      this.raw.exec('ROLLBACK');
      throw error;
    } finally {
      this.inTransaction = false;
    }
  }

  close(): void {
    if (this.raw.isOpen) this.raw.close();
  }
}
