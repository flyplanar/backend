import type { Database, Row } from '../database.ts';
import type { FlightStatusReport } from './aerodatabox.ts';

const DAY = 24 * 60 * 60 * 1000;
/** Conservative provider data retention cap: a retention limit, not a freshness TTL. */
export const CACHE_MAX_AGE_MS = 7 * DAY;

export interface FlightQuery {
  number: string;
  date: string;
  from: string;
  to: string;
}

export interface CacheEntry<T = FlightStatusReport> {
  /** Null records a "not found" answer (negative cache). */
  value: T | null;
  cachedAt: number;
}

export interface WatchRecord extends FlightQuery {
  id: string;
  userId: string;
  deviceId: string;
  expoPushToken: string;
  locale: 'en' | 'fr';
  /** Ascending times: J-1, H-3, H-1 (when still ahead at creation) and the arrival checkpoint last. */
  checkpoints: number[];
  nextCheckIndex: number;
  nextCheckAt: number;
  /** Latest provider report and when it was fetched from the provider. */
  snapshot: FlightStatusReport | null;
  snapshotAt: number | null;
  /** Report the user was last told about (or the baseline), and when it was fetched. */
  notified: FlightStatusReport | null;
  notifiedAt: number | null;
  /** Consecutive provider failures, reset by a successful check. */
  failureCount: number;
  /** Checks already spent after the arrival checkpoint. */
  followUps: number;
  /** The watch is removed at this time whatever happens. */
  expiresAt: number;
  createdAt: number;
}

export type WatchProgress = Pick<WatchRecord,
  'nextCheckIndex' | 'nextCheckAt' | 'snapshot' | 'snapshotAt' | 'notified' | 'notifiedAt' | 'failureCount' | 'followUps'>;

const json = (value: unknown) => (value ? JSON.stringify(value) : null);
const parseReport = (value: unknown) => (value ? (JSON.parse(String(value)) as FlightStatusReport) : null);
const optionalNumber = (value: unknown) => (value === null || value === undefined ? null : Number(value));

/** Provider cache, provider usage and watches. */
export class FlightStore {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  /** `T` is what was saved under that key: the key says what was asked. */
  getCacheEntry<T = FlightStatusReport>(key: string, now: number): CacheEntry<T> | null {
    const row = this.db.get('SELECT response_json, cached_at FROM status_cache WHERE cache_key = ?', key);
    if (!row || now - Number(row.cached_at) > CACHE_MAX_AGE_MS) return null;
    return { value: row.response_json ? (JSON.parse(String(row.response_json)) as T) : null, cachedAt: Number(row.cached_at) };
  }

  setCacheEntry(key: string, value: unknown, now: number): void {
    this.db.run(`INSERT INTO status_cache (cache_key, response_json, cached_at) VALUES (?, ?, ?)
      ON CONFLICT (cache_key) DO UPDATE SET response_json = excluded.response_json, cached_at = excluded.cached_at`, key, json(value), now);
  }

  /** Drops provider data past the retention limit and watches past their expiry. */
  purgeExpired(now: number): void {
    const oldest = now - CACHE_MAX_AGE_MS;
    this.db.run('DELETE FROM status_cache WHERE cached_at < ?', oldest);
    this.db.run('UPDATE watches SET snapshot_json = NULL, snapshot_at = NULL WHERE snapshot_at < ?', oldest);
    this.db.run('UPDATE watches SET notified_json = NULL, notified_at = NULL WHERE notified_at < ?', oldest);
    this.db.run('DELETE FROM watches WHERE expires_at <= ?', now);
    // Only the current month is ever counted.
    this.db.run('DELETE FROM provider_usage WHERE day < ?', new Date(now - 31 * DAY).toISOString().slice(0, 10));
  }

  providerCalls(now: number, userId?: string): { today: number; month: number } {
    const day = new Date(now).toISOString().slice(0, 10);
    const row = this.db.get(
      `SELECT COALESCE(SUM(calls), 0) AS month, COALESCE(SUM(CASE WHEN day = ?1 THEN calls END), 0) AS today
         FROM provider_usage WHERE day >= ?2 AND day <= ?1 AND (?3 IS NULL OR user_id = ?3)`, day, `${day.slice(0, 7)}-01`, userId ?? null)!;
    return { today: Number(row.today), month: Number(row.month) };
  }

  countProviderCall(now: number, userId: string): void {
    this.db.run(`INSERT INTO provider_usage (day, user_id, calls) VALUES (?, ?, 1)
      ON CONFLICT (day, user_id) DO UPDATE SET calls = calls + 1`, new Date(now).toISOString().slice(0, 10), userId);
  }

  /** Inserts the watch unless the same flight is already watched by the same phone. */
  insertWatch(watch: WatchRecord): boolean {
    return this.db.run(
      `INSERT INTO watches (id, user_id, device_id, number, date, from_code, to_code, expo_push_token, locale, checkpoints_json,
         next_check_index, next_check_at, snapshot_json, snapshot_at, notified_json, notified_at, failure_count, follow_ups, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, number, date, from_code, to_code, expo_push_token) DO NOTHING`,
      watch.id, watch.userId, watch.deviceId, watch.number, watch.date, watch.from, watch.to, watch.expoPushToken, watch.locale,
      JSON.stringify(watch.checkpoints), watch.nextCheckIndex, watch.nextCheckAt, json(watch.snapshot), watch.snapshotAt,
      json(watch.notified), watch.notifiedAt, watch.failureCount, watch.followUps, watch.expiresAt, watch.createdAt,
    ) > 0;
  }

  findWatch(userId: string, query: FlightQuery, expoPushToken: string): WatchRecord | null {
    const row = this.db.get(
      'SELECT * FROM watches WHERE user_id = ? AND number = ? AND date = ? AND from_code = ? AND to_code = ? AND expo_push_token = ?',
      userId, query.number, query.date, query.from, query.to, expoPushToken);
    return row ? toWatch(row) : null;
  }

  countWatches(): number {
    return Number(this.db.get('SELECT COUNT(*) AS n FROM watches')!.n);
  }

  /** Counted per connected phone, which the caller cannot choose, unlike the push token. */
  countWatchesForDevice(deviceId: string): number {
    return Number(this.db.get('SELECT COUNT(*) AS n FROM watches WHERE device_id = ?', deviceId)!.n);
  }

  getWatch(id: string): WatchRecord | null {
    const row = this.db.get('SELECT * FROM watches WHERE id = ?', id);
    return row ? toWatch(row) : null;
  }

  listWatches(userId: string): WatchRecord[] {
    return this.db.all('SELECT * FROM watches WHERE user_id = ? ORDER BY next_check_at', userId).map(toWatch);
  }

  listDueWatches(now: number, limit = 100): WatchRecord[] {
    return this.db.all('SELECT * FROM watches WHERE next_check_at <= ? ORDER BY next_check_at LIMIT ?', now, limit).map(toWatch);
  }

  updateWatch(id: string, p: WatchProgress): void {
    this.db.run(
      `UPDATE watches SET next_check_index = ?, next_check_at = ?, snapshot_json = ?, snapshot_at = ?,
         notified_json = ?, notified_at = ?, failure_count = ?, follow_ups = ? WHERE id = ?`,
      p.nextCheckIndex, p.nextCheckAt, json(p.snapshot), p.snapshot ? p.snapshotAt : null,
      json(p.notified), p.notified ? p.notifiedAt : null, p.failureCount, p.followUps, id);
  }

  deleteWatch(id: string, userId?: string): boolean {
    return this.db.run('DELETE FROM watches WHERE id = ?1 AND (?2 IS NULL OR user_id = ?2)', id, userId ?? null) > 0;
  }

  deleteWatchesForToken(expoPushToken: string): number {
    return this.db.run('DELETE FROM watches WHERE expo_push_token = ?', expoPushToken);
  }
}

function toWatch(row: Row): WatchRecord {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    deviceId: String(row.device_id),
    number: String(row.number),
    date: String(row.date),
    from: String(row.from_code),
    to: String(row.to_code),
    expoPushToken: String(row.expo_push_token),
    locale: row.locale === 'fr' ? 'fr' : 'en',
    checkpoints: JSON.parse(String(row.checkpoints_json)) as number[],
    nextCheckIndex: Number(row.next_check_index),
    nextCheckAt: Number(row.next_check_at),
    snapshot: parseReport(row.snapshot_json),
    snapshotAt: optionalNumber(row.snapshot_at),
    notified: parseReport(row.notified_json),
    notifiedAt: optionalNumber(row.notified_at),
    failureCount: Number(row.failure_count),
    followUps: Number(row.follow_ups),
    expiresAt: Number(row.expires_at),
    createdAt: Number(row.created_at),
  };
}
