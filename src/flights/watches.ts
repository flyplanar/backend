import { randomUUID } from 'node:crypto';
import { ProviderError, type FlightStatusReport } from './aerodatabox.ts';
import { STATUS_PROVIDER_INFO } from './status-provider.ts';
import type { FlightStatusService, StatusResult } from './status-service.ts';
import type { FlightQuery, FlightStore, WatchProgress, WatchRecord } from './store.ts';
import { sendExpoPush, type PushMessage } from './push.ts';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

const TERMINAL_STATUSES = new Set(['arrived', 'landed', 'cancelled', 'diverted']);
/** Worth a notification even when no earlier live status is known. */
const DISRUPTED_STATUSES = new Set(['delayed', 'cancelled', 'diverted']);
/** The watch is removed this long after the arrival checkpoint, whatever happened. */
export const ARRIVAL_GRACE_MS = 24 * HOUR;
/** Rechecks after the (estimated) arrival while the landing is not confirmed; then the watch ends. */
export const FOLLOW_UP_OFFSETS_MS = [30 * MINUTE, 90 * MINUTE, 3 * HOUR] as const;
const MIN_FOLLOW_UP_GAP_MS = 15 * MINUTE;
/** A provider answer this recent is reused instead of calling the provider again. */
export const WATCH_REFRESH_REUSE_MS = 2 * MINUTE;
const PROVIDER_BACKOFF = { baseMs: 5 * MINUTE, capMs: 2 * HOUR };
const QUOTA_BACKOFF = { baseMs: HOUR, capMs: 24 * HOUR };
/** For a limit counted per minute: many watches due together must not silence the others for an hour. */
const BRIEF_QUOTA_BACKOFF = { baseMs: 2 * MINUTE, capMs: 24 * HOUR };
const DUE_BATCH = 100;

export interface CreateWatchInput extends FlightQuery {
  userId: string;
  deviceId: string;
  expoPushToken: string;
  locale: 'en' | 'fr';
}

export interface WatchLimits {
  perDevice: number;
  total: number;
}

export interface WatchServiceOptions {
  fetcher?: typeof fetch;
  now?: () => number;
  onError?: (message: string) => void;
  /** Read on every creation: an administrator can change them while the instance runs. */
  limits?: () => WatchLimits;
}

export class WatchLimitError extends Error {
  override name = 'WatchLimitError';
  readonly scope: 'device' | 'instance';
  constructor(scope: 'device' | 'instance') {
    super(scope === 'device' ? 'Too many active watches for this device' : 'This instance watches too many flights');
    this.scope = scope;
  }
}

export class WatchScheduleError extends Error {
  override name = 'WatchScheduleError';
  readonly code: 'flight_not_schedulable' | 'flight_has_no_future_checkpoints';
  constructor(code: WatchScheduleError['code']) {
    super(code === 'flight_not_schedulable' ? 'Flight has no scheduled departure time' : 'Flight has no future watch checkpoints');
    this.code = code;
  }
}

/** State shared by the checks of one pass over the due watches. */
interface Pass {
  /** One provider call per flight per pass, shared by every watch on that flight. */
  refreshes: Map<string, Promise<StatusResult>>;
  /** Push tokens found dead during this pass: their remaining watches are already deleted. */
  deadTokens: Set<string>;
}

const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) : Number.NaN);
const backoff = (policy: { baseMs: number; capMs: number }, attempt: number) =>
  Math.min(policy.baseMs * 2 ** Math.max(0, attempt - 1), policy.capMs);
const minutes = (ms: number) => Math.round(ms / MINUTE);

export class WatchService {
  private readonly store: FlightStore;
  private readonly status: FlightStatusService;
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;
  private readonly onError: (message: string) => void;
  private readonly limits: () => WatchLimits;
  private timer: NodeJS.Timeout | null = null;
  private current: Promise<void> | null = null;
  private stopping = false;
  /** Checks are paused until then after the provider reported its quota exhausted. */
  private pausedUntil = 0;
  private quotaStrikes = 0;
  /** Set when the provider rejects the key: only a new configuration helps. */
  private providerDisabled = false;
  /** Changes with the provider settings, to recognise answers to requests made with the previous ones. */
  private generation = 0;

  constructor(store: FlightStore, status: FlightStatusService, options: WatchServiceOptions = {}) {
    this.store = store;
    this.status = status;
    this.fetcher = options.fetcher ?? fetch;
    this.now = options.now ?? Date.now;
    this.onError = options.onError ?? (() => undefined);
    this.limits = options.limits ?? (() => ({ perDevice: 20, total: 1000 }));
  }

  /** Returns the existing watch when the same device already watches this flight. */
  async create(input: CreateWatchInput): Promise<{ watch: WatchRecord; created: boolean } | null> {
    const existing = this.store.findWatch(input.userId, input, input.expoPushToken);
    if (existing) return { watch: existing, created: false };
    this.assertRoom(input.deviceId);

    const baseline = await this.status.getStatus(input, { userId: input.userId, allowStale: true });
    if (!baseline.report) return null;
    const report = baseline.report;
    const departureAt = time(report.departure.gateTime.scheduled);
    if (!Number.isFinite(departureAt)) throw new WatchScheduleError('flight_not_schedulable');
    const now = this.now();
    const scheduledArrivalAt = time(report.arrival.gateTime.scheduled);
    const arrivalAt = Number.isFinite(scheduledArrivalAt) && scheduledArrivalAt > departureAt
      ? scheduledArrivalAt
      : departureAt + 6 * HOUR;
    if (arrivalAt <= now) throw new WatchScheduleError('flight_has_no_future_checkpoints');
    const beforeDeparture = [departureAt - 24 * HOUR, departureAt - 3 * HOUR, departureAt - HOUR]
      .filter((at) => at > now && at < arrivalAt);
    const checkpoints = [...beforeDeparture, arrivalAt];

    const watch: WatchRecord = {
      ...input,
      id: randomUUID(),
      checkpoints,
      nextCheckIndex: 0,
      nextCheckAt: checkpoints[0]!,
      snapshot: report,
      snapshotAt: baseline.fetchedAt,
      notified: report,
      notifiedAt: baseline.fetchedAt,
      failureCount: 0,
      followUps: 0,
      expiresAt: arrivalAt + ARRIVAL_GRACE_MS,
      createdAt: now,
    };
    // Requests made in parallel all passed the first check while the provider was answering.
    this.assertRoom(input.deviceId);
    if (!this.store.insertWatch(watch)) {
      // A concurrent request registered the same watch first.
      const raced = this.store.findWatch(input.userId, input, input.expoPushToken);
      if (raced) return { watch: raced, created: false };
      throw new Error('Watch could not be stored');
    }
    return { watch, created: true };
  }

  private assertRoom(deviceId: string): void {
    const limits = this.limits();
    if (this.store.countWatchesForDevice(deviceId) >= limits.perDevice) throw new WatchLimitError('device');
    if (this.store.countWatches() >= limits.total) throw new WatchLimitError('instance');
  }

  delete(id: string, userId: string): boolean {
    return this.store.deleteWatch(id, userId);
  }

  /** Whether checks are running, for the administrator. */
  state(): 'running' | 'paused' | 'rejected' {
    if (this.providerDisabled) return 'rejected';
    return this.now() < this.pausedUntil ? 'paused' : 'running';
  }

  /** Called when the provider key, gateway or limits change: earlier refusals no longer apply. */
  resume(): void {
    this.generation += 1;
    this.providerDisabled = false;
    this.pausedUntil = 0;
    this.quotaStrikes = 0;
  }

  start(intervalMs = 60_000): void {
    if (this.timer) return;
    this.stopping = false;
    this.timer = setInterval(() => {
      void this.runDue();
    }, intervalMs);
    this.timer.unref();
    void this.runDue();
  }

  /** Stops the timer and waits for a pass in progress, so the database can be closed safely. */
  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.current;
  }

  /** Runs one pass over the due watches; never rejects. */
  runDue(): Promise<void> {
    if (!this.current) {
      this.current = this.runPass().finally(() => {
        this.current = null;
      });
    }
    return this.current;
  }

  private async runPass(): Promise<void> {
    try {
      const now = this.now();
      this.store.purgeExpired(now);
      if (this.stopping || this.providerDisabled || !this.status.configured || now < this.pausedUntil) return;
      const pass: Pass = { refreshes: new Map(), deadTokens: new Set() };
      for (const watch of this.store.listDueWatches(now, DUE_BATCH)) {
        if (this.stopping || this.providerDisabled || now < this.pausedUntil) break;
        if (pass.deadTokens.has(watch.expoPushToken)) continue;
        await this.check(watch, now, pass);
      }
    } catch {
      // Third-party fetch/SQLite errors can contain URLs or request details. Keep diagnostics
      // useful without copying any exception text (or embedded credentials) into the logs.
      this.onError('Flight watch pass failed');
    }
  }

  private refresh(watch: WatchRecord, pass: Pass): Promise<StatusResult> {
    const key = this.status.cacheKey(watch);
    let pending = pass.refreshes.get(key);
    if (!pending) {
      pending = this.status.getStatus(watch, { userId: watch.userId, automatic: true, maxAgeMs: WATCH_REFRESH_REUSE_MS });
      pass.refreshes.set(key, pending);
    }
    return pending;
  }

  private async check(watch: WatchRecord, now: number, pass: Pass): Promise<void> {
    if (now >= watch.expiresAt) {
      this.store.deleteWatch(watch.id);
      return;
    }
    let result: StatusResult;
    const { generation } = this;
    try {
      result = await this.refresh(watch, pass);
    } catch (error) {
      // Refused under settings that have changed since: the watch is still due, the next pass uses the new ones.
      if (generation !== this.generation) return;
      this.afterProviderError(watch, now, error);
      return;
    }
    this.quotaStrikes = 0;

    const report = result.report;
    const progress: WatchProgress = {
      nextCheckIndex: watch.nextCheckIndex,
      nextCheckAt: watch.nextCheckAt,
      snapshot: report ?? watch.snapshot,
      snapshotAt: report ? result.fetchedAt : watch.snapshotAt,
      notified: watch.notified,
      notifiedAt: watch.notifiedAt,
      failureCount: 0,
      followUps: watch.followUps,
    };

    if (report) {
      const previous = watch.notified ?? watch.snapshot;
      // Nothing live to compare with: the watch began with a timetable, or its first report has expired.
      const baseline = previous?.timetable && !report.timetable ? null : previous;
      if (!baseline && !DISRUPTED_STATUSES.has(report.status)) {
        progress.notified = report;
        progress.notifiedAt = result.fetchedAt;
      } else {
        if (baseline && !watch.notified) {
          progress.notified = watch.snapshot;
          progress.notifiedAt = watch.snapshotAt;
        }
        // Another source words gates and delays its own way: start again from it, unless the flight is
        // over or newly disrupted, because nothing later would tell.
        const sameSource = !baseline || baseline.provider === report.provider;
        const over = (TERMINAL_STATUSES.has(report.status) || DISRUPTED_STATUSES.has(report.status)) && report.status !== baseline?.status;
        const changes = !baseline ? ['status'] : sameSource ? changedFields(baseline, report) : over ? ['status'] : [];
        if (!sameSource && !over) {
          progress.notified = report;
          progress.notifiedAt = result.fetchedAt;
        }
        if (changes.length > 0) {
          const outcome = await sendExpoPush(notification(watch, changes, report), this.fetcher);
          if (outcome.kind === 'token_invalid') {
            pass.deadTokens.add(watch.expoPushToken);
            const removed = this.store.deleteWatchesForToken(watch.expoPushToken);
            this.onError(`Expo Push Service rejected an invalid token; removed ${removed} watch(es) for this device`);
            return;
          }
          if (outcome.kind !== 'delivered') this.onError(`Flight watch notification failed (${outcome.kind})`);
          // A transient failure keeps the old baseline, so the change is sent again at the next check.
          if (outcome.kind !== 'transient') {
            progress.notified = report;
            progress.notifiedAt = result.fetchedAt;
          }
        }
      }
      if (TERMINAL_STATUSES.has(report.status)) {
        this.store.deleteWatch(watch.id);
        return;
      }
    }

    // Jump to the next checkpoint still ahead: checkpoints missed during downtime are not replayed.
    const upcoming = watch.checkpoints.findIndex((at) => at > now);
    if (upcoming >= 0) {
      progress.nextCheckIndex = upcoming;
      progress.nextCheckAt = watch.checkpoints[upcoming]!;
      this.store.updateWatch(watch.id, progress);
      return;
    }
    this.scheduleFollowUp(watch, now, progress, report ?? watch.snapshot);
  }

  /** After the arrival checkpoint: a few bounded rechecks around the estimated arrival, then the watch ends. */
  private scheduleFollowUp(watch: WatchRecord, now: number, progress: WatchProgress, report: FlightStatusReport | null): void {
    const used = watch.followUps;
    const offset = FOLLOW_UP_OFFSETS_MS[used];
    if (offset === undefined) {
      this.store.deleteWatch(watch.id);
      return;
    }
    const arrivalCheckpoint = watch.checkpoints.at(-1)!;
    const estimatedArrival = time(report?.arrival.gateTime.estimated ?? report?.arrival.gateTime.scheduled);
    const base = Number.isFinite(estimatedArrival) ? Math.max(arrivalCheckpoint, estimatedArrival) : arrivalCheckpoint;
    const nextAt = Math.max(now + MIN_FOLLOW_UP_GAP_MS, base + offset);
    if (nextAt >= watch.expiresAt) {
      this.store.deleteWatch(watch.id);
      return;
    }
    this.store.updateWatch(watch.id, {
      ...progress,
      nextCheckIndex: watch.checkpoints.length - 1,
      nextCheckAt: nextAt,
      followUps: used + 1,
    });
  }

  private afterProviderError(watch: WatchRecord, now: number, error: unknown): void {
    const kind = error instanceof ProviderError ? error.kind : 'network';
    if (kind === 'auth') {
      if (!this.providerDisabled) {
        this.onError('Flight data provider rejected the configured key; watch checks are disabled until the key is changed');
      }
      this.providerDisabled = true;
      return;
    }

    let delay: number;
    const brief = error instanceof ProviderError && error.brief;
    if (kind === 'quota') {
      this.quotaStrikes += 1;
      delay = backoff(brief ? BRIEF_QUOTA_BACKOFF : QUOTA_BACKOFF, this.quotaStrikes);
      this.pausedUntil = Math.max(this.pausedUntil, now + delay);
      this.onError(`Flight data provider quota reached; watch checks paused for ${minutes(delay)} min`);
    } else {
      delay = backoff(PROVIDER_BACKOFF, watch.failureCount + 1);
      this.onError(`Flight watch check failed (${kind}); retry in ${minutes(delay)} min`);
    }

    let followUps = watch.followUps;
    let nextCheckIndex = watch.nextCheckIndex;
    let nextCheckAt = now + delay;
    const upcoming = watch.checkpoints.findIndex((at) => at > now);
    if (upcoming < 0 && !brief) {
      // Failed checks after arrival use up the bounded follow-ups too. A limit per minute does not:
      // its short retries would end the watch within minutes, so only its expiry does.
      if (followUps >= FOLLOW_UP_OFFSETS_MS.length) {
        this.store.deleteWatch(watch.id);
        return;
      }
      followUps += 1;
    } else if (upcoming >= 0 && watch.checkpoints[upcoming]! < nextCheckAt) {
      nextCheckIndex = upcoming;
      nextCheckAt = watch.checkpoints[upcoming]!;
    }
    if (nextCheckAt >= watch.expiresAt) {
      this.store.deleteWatch(watch.id);
      return;
    }
    this.store.updateWatch(watch.id, {
      nextCheckIndex,
      nextCheckAt,
      snapshot: watch.snapshot,
      snapshotAt: watch.snapshotAt,
      notified: watch.notified,
      notifiedAt: watch.notifiedAt,
      failureCount: watch.failureCount + 1,
      followUps,
    });
  }
}

export function changedFields(previous: FlightStatusReport, next: FlightStatusReport): string[] {
  const changes: string[] = [];
  if (previous.status !== next.status) changes.push('status');
  if (previous.departure.gate !== next.departure.gate) changes.push('departure gate');
  if (previous.arrival.gate !== next.arrival.gate) changes.push('arrival gate');
  if (previous.departure.terminal !== next.departure.terminal) changes.push('departure terminal');
  if (previous.arrival.terminal !== next.arrival.terminal) changes.push('arrival terminal');
  if (delayDifference(previous.delayMinutes, next.delayMinutes) >= 5) changes.push('departure delay');
  if (delayDifference(previous.arrivalDelayMinutes, next.arrivalDelayMinutes) >= 5) changes.push('arrival delay');
  return changes;
}

function delayDifference(previous: number | null, next: number | null): number {
  return Math.abs((previous ?? 0) - (next ?? 0));
}

const FRENCH_LABELS: Record<string, string> = {
  status: 'statut',
  'departure gate': 'porte de départ',
  'arrival gate': 'porte d’arrivée',
  'departure terminal': 'terminal de départ',
  'arrival terminal': 'terminal d’arrivée',
  'departure delay': 'retard au départ',
  'arrival delay': 'retard à l’arrivée',
};

function notification(watch: WatchRecord, changes: string[], report: FlightStatusReport): PushMessage {
  const labels = watch.locale === 'fr' ? changes.map((change) => FRENCH_LABELS[change] ?? change) : changes;
  const attribution = STATUS_PROVIDER_INFO[report.provider];
  return {
    to: watch.expoPushToken,
    title: watch.locale === 'fr' ? `Mise à jour du vol ${watch.number}` : `Flight ${watch.number} update`,
    body: watch.locale === 'fr'
      ? `Changement : ${labels.join(', ')}. Données ${attribution.name} (${attribution.url}).`
      : `Changed: ${labels.join(', ')}. ${attribution.name} data (${attribution.url}).`,
    sound: 'default',
    data: { watchId: watch.id, number: watch.number, date: watch.date, attribution: attribution.url },
  };
}
