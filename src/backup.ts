import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import type { Database, Row } from './database.ts';

const compress = promisify(gzip);
const decompress = promisify(gunzip);

const DAY = 24 * 60 * 60 * 1000;
export const MAX_POINTS = 250_000;
const MAX_FLIGHT_BYTES = 8 * 1024;
const MAX_FLIGHTS = 50_000;
const MAX_TRACKS = 50_000;
const PREVIEW_POINTS = 160;
/** Generous bound for a stored track body: refuses a corrupted or hostile row instead of exhausting memory. */
const MAX_TRACK_BYTES = 64 * 1024 * 1024;

export class BackupError extends Error {
  override name = 'BackupError';
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const invalid = (message: string) => new BackupError('invalid_backup', message);

const RECORD_ID = /^[A-Za-z0-9_-]{8,64}$/;
export const isRecordId = (value: unknown): value is string => typeof value === 'string' && RECORD_ID.test(value);

const NUMBER_COLUMNS = ['lat', 'lon', 'alt_gnss_m', 'ground_speed_mps', 'track_deg', 'vertical_speed_mps', 'pressure_hpa', 'h_accuracy_m'] as const;
const TEXT_COLUMNS = {
  source: new Set(['gnss', 'estimated', 'simulated', 'imported']),
  phase: new Set(['parked', 'taxi', 'takeoff', 'climb', 'cruise', 'descent', 'approach', 'landing', 'unknown']),
} as const;

export type Points = { t: number[]; source: string[]; phase: string[] } & Record<(typeof NUMBER_COLUMNS)[number], (number | null)[]>;
export interface BatterySample { t: number; level: number; charging: number }
export type FlightData = Record<string, string | number | null>;

export interface TrackInput {
  revision: string;
  track: { flight_id: string | null; started_at: number; ended_at: number; summary: string | null; simulated: number };
  points: Points;
  battery: BatterySample[];
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 1e14;
const within = (value: unknown, max: number): value is number => typeof value === 'number' && Math.abs(value) <= max;

function checkRevision(value: unknown): string {
  if (typeof value !== 'string' || !/^[\x21-\x7e]{1,64}$/.test(value)) throw invalid('revision must be 1 to 64 visible characters');
  return value;
}

export function checkFlight(item: unknown): { id: string; revision: string; data: FlightData; json: string } {
  if (!isObject(item) || !isRecordId(item.id)) throw invalid('Each flight needs a valid id');
  const revision = checkRevision(item.revision);
  const data = item.data;
  if (!isObject(data)) throw invalid(`Flight ${item.id} has no data`);
  for (const [key, value] of Object.entries(data)) {
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(key)) throw invalid(`Flight ${item.id} has an invalid column`);
    if (value !== null && typeof value !== 'string' && (typeof value !== 'number' || !Number.isFinite(value))) {
      throw invalid(`Flight ${item.id}: ${key} must be text, a number or null`);
    }
  }
  if (data.id !== undefined && data.id !== item.id) throw invalid(`Flight ${item.id} does not match its data`);
  if (typeof data.departure_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(data.departure_date)) throw invalid(`Flight ${item.id} has no valid departure_date`);
  for (const side of ['dep', 'arr']) {
    if (typeof data[`${side}_code`] !== 'string') throw invalid(`Flight ${item.id} has no ${side}_code`);
    if (!within(data[`${side}_lat`], 90) || !within(data[`${side}_lon`], 360)) throw invalid(`Flight ${item.id} has invalid ${side} coordinates`);
  }
  const json = JSON.stringify({ ...data, id: item.id });
  if (Buffer.byteLength(json) > MAX_FLIGHT_BYTES) throw invalid(`Flight ${item.id} is too large`);
  return { id: item.id, revision, data: data as FlightData, json };
}

export function checkTrack(body: unknown): TrackInput {
  if (!isObject(body) || !isObject(body.track) || !isObject(body.points)) throw invalid('A track needs revision, track and points');
  const revision = checkRevision(body.revision);
  const { flight_id: flightId = null, started_at: startedAt, ended_at: endedAt, summary = null, simulated = 0 } = body.track;
  if (flightId !== null && !isRecordId(flightId)) throw invalid('flight_id is invalid');
  if (!isTime(startedAt) || !isTime(endedAt) || endedAt < startedAt) throw invalid('started_at and ended_at must be ordered times');
  if (summary !== null) {
    if (typeof summary !== 'string' || summary.length > 16_384) throw invalid('summary must be JSON text');
    try {
      if (!isObject(JSON.parse(summary))) throw new Error();
    } catch {
      throw invalid('summary must be JSON text');
    }
  }

  const source = body.points;
  const t = source.t;
  if (!Array.isArray(t)) throw invalid('points.t is missing');
  if (t.length > MAX_POINTS) throw invalid(`A track can have ${MAX_POINTS} points at most`);
  for (let i = 0; i < t.length; i += 1) if (!isTime(t[i]) || (i > 0 && t[i] <= t[i - 1])) throw invalid('points.t must be increasing times');
  // Only the known columns are kept, in a fixed order.
  const points: Record<string, unknown> = { t };
  for (const name of NUMBER_COLUMNS) {
    const column = source[name];
    if (!Array.isArray(column) || column.length !== t.length) throw invalid(`points.${name} must have one value per time`);
    const max = name === 'lat' ? 90 : name === 'lon' ? 360 : 1e7;
    const required = name === 'lat' || name === 'lon';
    if (!column.every((value) => (value === null ? !required : within(value, max)))) throw invalid(`points.${name} has an invalid value`);
    points[name] = column;
  }
  for (const [name, allowed] of Object.entries(TEXT_COLUMNS)) {
    const column = source[name];
    if (!Array.isArray(column) || column.length !== t.length) throw invalid(`points.${name} must have one value per time`);
    if (!column.every((value) => allowed.has(value as never))) throw invalid(`points.${name} has an invalid value`);
    points[name] = column;
  }

  const battery = body.battery ?? [];
  if (!Array.isArray(battery) || battery.length > 10_000) throw invalid('battery is invalid');
  const samples = battery.map((sample: unknown) => {
    if (!isObject(sample) || !isTime(sample.t) || !within(sample.level, 1)) throw invalid('battery has an invalid sample');
    return { t: sample.t, level: sample.level, charging: sample.charging ? 1 : 0 };
  });

  return {
    revision,
    track: { flight_id: flightId as string | null, started_at: startedAt, ended_at: endedAt, summary: summary as string | null, simulated: simulated ? 1 : 0 },
    points: points as unknown as Points,
    battery: samples,
  };
}

/** A light [lon, lat] line, evenly thinned, so lists and maps never read the full track. */
export function previewLine(points: Pick<Points, 'lat' | 'lon'>, max = PREVIEW_POINTS): [number, number][] {
  const n = points.lat.length;
  const step = Math.max(1, (n - 1) / (max - 1));
  const line: [number, number][] = [];
  for (let i = 0; i < Math.min(n, max); i += 1) {
    const at = Math.min(n - 1, Math.round(i * step));
    line.push([Number(points.lon[at]!.toFixed(4)), Number(points.lat[at]!.toFixed(4))]);
  }
  return line;
}

type Kind = 'flights' | 'tracks';
export interface Usage { bytes: number; quotaBytes: number | null }

/** Flights and tracks sent by phones. Every query is bound to one account. */
export class BackupStore {
  private readonly database: Database;
  private readonly quotaBytes: () => number | null;
  private readonly now: () => number;

  constructor(database: Database, quotaBytes: () => number | null, now: () => number = Date.now) {
    this.database = database;
    this.quotaBytes = quotaBytes;
    this.now = now;
  }

  usage(userId: string): Usage {
    const row = this.database.get(
      `SELECT (SELECT COALESCE(SUM(bytes), 0) FROM backup_flights WHERE user_id = ?1)
            + (SELECT COALESCE(SUM(bytes), 0) FROM backup_tracks WHERE user_id = ?1) AS n`, userId);
    return { bytes: Number(row!.n), quotaBytes: this.quotaBytes() };
  }

  private assertRoom(userId: string): void {
    const { bytes, quotaBytes } = this.usage(userId);
    if (quotaBytes !== null && bytes > quotaBytes) throw new BackupError('quota_exceeded', 'This account has no backup space left', 413);
  }

  /** What a phone compares itself with. Erased records stay listed as deleted, without their content. */
  manifest(userId: string) {
    const entries = (kind: Kind) =>
      this.database.all(
        `SELECT id, revision, deleted_at IS NOT NULL AS deleted FROM backup_${kind} WHERE user_id = ?1
         UNION ALL SELECT id, revision, 1 FROM backup_erased WHERE user_id = ?1 AND kind = '${kind}' ORDER BY id`, userId)
        .map((row) => ({ id: String(row.id), revision: String(row.revision), deleted: row.deleted === 1 }));
    return { flights: entries('flights'), tracks: entries('tracks'), usage: this.usage(userId) };
  }

  /** Ids saved here, trash included and erased ones left out. */
  savedIds(userId: string): Record<Kind, Set<string>> {
    const ids = (kind: Kind) => new Set(this.database.all(`SELECT id FROM backup_${kind} WHERE user_id = ?`, userId).map((row) => String(row.id)));
    return { flights: ids('flights'), tracks: ids('tracks') };
  }

  count(userId: string): { flights: number; tracks: number; bytes: number } {
    const n = (kind: Kind) => Number(this.database.get(`SELECT COUNT(*) AS n FROM backup_${kind} WHERE user_id = ? AND deleted_at IS NULL`, userId)!.n);
    return { flights: n('flights'), tracks: n('tracks'), bytes: this.usage(userId).bytes };
  }

  private forgetErased(kind: Kind, userId: string, id: string): void {
    this.database.run('DELETE FROM backup_erased WHERE user_id = ? AND kind = ? AND id = ?', userId, kind, id);
  }

  saveFlights(userId: string, items: unknown[]): number {
    const flights = items.map(checkFlight);
    this.database.transaction(() => {
      for (const { id, revision, json } of flights) {
        this.database.run(
          `INSERT INTO backup_flights (user_id, id, revision, data, bytes, updated_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (user_id, id) DO UPDATE SET revision = excluded.revision, data = excluded.data, bytes = excluded.bytes,
             updated_at = excluded.updated_at, deleted_at = NULL`,
          userId, id, revision, json, Buffer.byteLength(json), this.now(),
        );
        this.forgetErased('flights', userId, id);
      }
      const { n } = this.database.get('SELECT COUNT(*) AS n FROM backup_flights WHERE user_id = ?', userId)!;
      if (Number(n) > MAX_FLIGHTS) throw new BackupError('quota_exceeded', 'This account has too many flights', 413);
      this.assertRoom(userId);
    });
    return flights.length;
  }

  async saveTrack(userId: string, id: string, body: unknown): Promise<void> {
    if (!isRecordId(id)) throw invalid('The track id is invalid');
    const { revision, track, points, battery } = checkTrack(body);
    const packed = await compress(JSON.stringify({ points, battery }));
    const preview = JSON.stringify(previewLine(points));
    const bytes = packed.byteLength + preview.length + (track.summary?.length ?? 0);
    this.database.transaction(() => {
      this.database.run(
        `INSERT INTO backup_tracks (user_id, id, revision, flight_id, started_at, ended_at, summary, simulated, point_count, preview, bytes, updated_at, body)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id, id) DO UPDATE SET revision = excluded.revision, flight_id = excluded.flight_id, started_at = excluded.started_at,
           ended_at = excluded.ended_at, summary = excluded.summary, simulated = excluded.simulated, point_count = excluded.point_count,
           preview = excluded.preview, bytes = excluded.bytes, updated_at = excluded.updated_at, body = excluded.body, deleted_at = NULL`,
        userId, id, revision, track.flight_id, track.started_at, track.ended_at, track.summary, track.simulated, points.t.length, preview, bytes, this.now(), packed,
      );
      this.forgetErased('tracks', userId, id);
      const { n } = this.database.get('SELECT COUNT(*) AS n FROM backup_tracks WHERE user_id = ?', userId)!;
      if (Number(n) > MAX_TRACKS) throw new BackupError('quota_exceeded', 'This account has too many tracks', 413);
      this.assertRoom(userId);
    });
  }

  flightsAfter(userId: string, after: string, limit: number) {
    const rows = this.database.all(
      'SELECT id, revision, data FROM backup_flights WHERE user_id = ? AND deleted_at IS NULL AND id > ? ORDER BY id LIMIT ?', userId, after, limit + 1);
    const items = rows.slice(0, limit).map((row) => ({ id: String(row.id), revision: String(row.revision), data: JSON.parse(String(row.data)) as FlightData }));
    return { items, next: rows.length > limit ? items.at(-1)!.id : null };
  }

  async track(userId: string, id: string, trashed = true): Promise<({ id: string } & TrackInput) | null> {
    const row = this.database.get('SELECT * FROM backup_tracks WHERE user_id = ? AND id = ?', userId, id);
    if (!row || (!trashed && row.deleted_at !== null)) return null;
    const body = JSON.parse((await decompress(row.body as Uint8Array, { maxOutputLength: MAX_TRACK_BYTES })).toString('utf8')) as Pick<TrackInput, 'points' | 'battery'>;
    return {
      id,
      revision: String(row.revision),
      track: {
        flight_id: row.flight_id as string | null,
        started_at: Number(row.started_at),
        ended_at: Number(row.ended_at),
        summary: row.summary as string | null,
        simulated: Number(row.simulated),
      },
      ...body,
    };
  }

  /** What the web logbook shows, trash included. */
  library(userId: string) {
    const optional = (value: unknown) => (value === null ? null : Number(value));
    return {
      flights: this.database.all('SELECT id, data, updated_at, deleted_at FROM backup_flights WHERE user_id = ?', userId).map((row) => ({
        id: String(row.id), data: JSON.parse(String(row.data)) as FlightData, updatedAt: Number(row.updated_at), deletedAt: optional(row.deleted_at),
      })),
      tracks: this.database.all(
        `SELECT id, flight_id, started_at, ended_at, summary, simulated, point_count, preview, updated_at, deleted_at
           FROM backup_tracks WHERE user_id = ?`, userId,
      ).map((row: Row) => ({
        id: String(row.id), flightId: row.flight_id as string | null, startedAt: Number(row.started_at), endedAt: Number(row.ended_at),
        summary: row.summary === null ? null : (JSON.parse(String(row.summary)) as Record<string, unknown>), simulated: row.simulated === 1,
        points: Number(row.point_count), preview: JSON.parse(String(row.preview)) as [number, number][],
        updatedAt: Number(row.updated_at), deletedAt: optional(row.deleted_at),
      })),
      usage: this.usage(userId),
    };
  }

  trackIds(userId: string): string[] {
    return this.database.all('SELECT id FROM backup_tracks WHERE user_id = ? AND deleted_at IS NULL ORDER BY started_at', userId).map((row) => String(row.id));
  }

  private each(ids: { flights: string[]; tracks: string[] }, task: (kind: Kind, id: string) => void): void {
    this.database.transaction(() => {
      for (const id of ids.flights) task('flights', id);
      for (const id of ids.tracks) task('tracks', id);
    });
  }

  trash(userId: string, ids: { flights: string[]; tracks: string[] }): void {
    this.each(ids, (kind, id) => this.database.run(`UPDATE backup_${kind} SET deleted_at = ? WHERE user_id = ? AND id = ? AND deleted_at IS NULL`, this.now(), userId, id));
  }

  restore(userId: string, ids: { flights: string[]; tracks: string[] }): void {
    this.each(ids, (kind, id) => this.database.run(`UPDATE backup_${kind} SET deleted_at = NULL WHERE user_id = ? AND id = ?`, userId, id));
  }

  /** Only what is already in the trash can be erased for good. */
  erase(userId: string, ids: { flights: string[]; tracks: string[] }): void {
    this.each(ids, (kind, id) => this.eraseWhere(kind, 'user_id = ? AND id = ? AND deleted_at IS NOT NULL', userId, id));
    // Enough to remember a lifetime of flights, and a bound for an account that would abuse it.
    this.database.run(
      `DELETE FROM backup_erased WHERE user_id = ?1 AND erased_at < (
         SELECT erased_at FROM backup_erased WHERE user_id = ?1 ORDER BY erased_at DESC LIMIT 1 OFFSET ${MAX_FLIGHTS})`, userId);
  }

  purgeTrash(days: number): void {
    const before = this.now() - days * DAY;
    this.database.transaction(() => {
      this.eraseWhere('flights', 'deleted_at <= ?', before);
      this.eraseWhere('tracks', 'deleted_at <= ?', before);
    });
  }

  private eraseWhere(kind: Kind, condition: string, ...values: (string | number)[]): void {
    this.database.run(
      `INSERT OR REPLACE INTO backup_erased (user_id, kind, id, revision, erased_at)
       SELECT user_id, '${kind}', id, revision, ${Math.trunc(this.now())} FROM backup_${kind} WHERE ${condition}`, ...values);
    this.database.run(`DELETE FROM backup_${kind} WHERE ${condition}`, ...values);
  }
}
