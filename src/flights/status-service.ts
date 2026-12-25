import { createHash } from 'node:crypto';
import { fetchAeroDataBoxStatus, type AeroDataBoxGateway, type FlightStatusReport, type StatusFetch, type StatusProviderId, ProviderError } from './aerodatabox.ts';
import { fetchAirLabsStatus } from './airlabs.ts';
import { fetchFlightAwareStatus } from './flightaware.ts';
import type { FlightQuery, FlightStore } from './store.ts';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** How long a "flight not found" answer is reused before asking the provider again. */
export const NOT_FOUND_TTL_MS = 30 * MINUTE;

const TERMINAL = new Set(['arrived', 'landed', 'cancelled', 'diverted']);
const MOVING = new Set(['boarding', 'departed', 'airborne']);

export interface StatusResult {
  report: FlightStatusReport | null;
  /** Served from the cache without calling the provider. */
  cached: boolean;
  /** Served from the cache past its freshness TTL because the provider failed. */
  stale: boolean;
  /** When this answer was fetched from the provider. */
  fetchedAt: number;
}

export interface StatusOptions {
  /** Who the provider call is counted for. */
  userId: string;
  /** Automatic checks count towards the instance limit but not towards the person's daily share. */
  automatic?: boolean;
  /** Reuse a cached answer at most this old; defaults to the phase-dependent freshness TTL. */
  maxAgeMs?: number;
  /** On a transient provider failure, serve an expired (but retained) cached report. */
  allowStale?: boolean;
  /** Ask this provider alone, even while it is resting: to test its key. */
  only?: StatusProviderId;
}

/** Read on every call: an administrator can change it while the instance runs. */
export interface ProviderSettings {
  provider: StatusProviderId;
  key: string;
  gateway: AeroDataBoxGateway;
  /** Asked in this order when the provider above has no answer. Those without a key are skipped. */
  fallbacks?: { provider: StatusProviderId; key: string }[];
  /** 0 means no limit. */
  monthlyCalls: number;
  dailyCallsPerUser: number;
}

/** A limit set on this instance, not one of the provider's. */
class BudgetError extends ProviderError {
  constructor(message: string) {
    super('quota', message);
  }
}

/** How long a provider that refused its key or ran out of quota is left alone while another can answer. */
const REST_MS = HOUR;
const BRIEF_REST_MS = 2 * MINUTE;

export class ProviderNotConfiguredError extends Error {
  override name = 'ProviderNotConfiguredError';
}

const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) : Number.NaN);

/**
 * How long a cached answer stays fresh enough to serve, by flight phase: minutes around
 * departure and in flight, hours for flights days ahead or already finished.
 */
export function freshnessTtl(report: FlightStatusReport | null, now: number): number {
  if (!report) return NOT_FOUND_TTL_MS;
  if (TERMINAL.has(report.status)) return 6 * HOUR;
  if (MOVING.has(report.status)) return 5 * MINUTE;
  const departure = time(report.departure.gateTime.estimated ?? report.departure.gateTime.scheduled);
  const arrival = time(report.arrival.gateTime.estimated ?? report.arrival.gateTime.scheduled);
  if (!Number.isFinite(departure)) return 30 * MINUTE;
  const untilDeparture = departure - now;
  if (untilDeparture <= 3 * HOUR) {
    // Past the expected arrival without a confirmed landing: the data rarely moves any more.
    if (Number.isFinite(arrival) && now > arrival + 2 * HOUR) return 30 * MINUTE;
    return 5 * MINUTE;
  }
  if (untilDeparture <= 24 * HOUR) return 30 * MINUTE;
  if (untilDeparture <= 72 * HOUR) return 3 * HOUR;
  return 12 * HOUR;
}

export function statusCacheKey(provider: StatusProviderId, gateway: string, key: string, query: FlightQuery): string {
  const keyFingerprint = createHash('sha256').update(key).digest('hex');
  return createHash('sha256').update([provider, gateway, keyFingerprint, query.number, query.date, query.from, query.to].join('|')).digest('hex');
}

const sourceKey = (source: ProviderSettings) => createHash('sha256').update([source.provider, source.gateway, source.key].join('|')).digest('hex');

function severity(error: unknown): number {
  if (!(error instanceof ProviderError)) return 0;
  if (error.kind === 'auth') return 3;
  if (error.kind === 'quota') return error.brief ? 1 : 2;
  return 0;
}

function isTransient(error: unknown): boolean {
  return !(error instanceof ProviderError) || error.kind === 'quota' || error.kind === 'http';
}

export class FlightStatusService {
  private readonly provider: () => ProviderSettings;
  private readonly store: FlightStore;
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;
  /** Identical requests made at the same time share one provider call. */
  private readonly pending = new Map<string, Promise<StatusResult>>();
  /** Providers left alone for a while, by provider and key: a new key starts afresh. */
  private readonly resting = new Map<string, { until: number; error: ProviderError }>();

  constructor(provider: () => ProviderSettings, store: FlightStore, fetcher: typeof fetch = fetch, now: () => number = Date.now) {
    this.provider = provider;
    this.store = store;
    this.fetcher = fetcher;
    this.now = now;
  }

  get configured(): boolean {
    return this.sources().length > 0;
  }

  /** Providers with a key, in the order they are asked. */
  private sources(): ProviderSettings[] {
    const settings = this.provider();
    return [settings, ...(settings.fallbacks ?? []).map((other) => ({ ...settings, ...other }))].filter((source) => source.key !== '');
  }

  /** Providers currently left alone and why, for the administrator: the others hide their failure. */
  problems(): { provider: StatusProviderId; reason: 'auth' | 'quota' }[] {
    const now = this.now();
    return this.sources().flatMap((source) => {
      const rest = this.resting.get(sourceKey(source));
      return rest && rest.until > now ? [{ provider: source.provider, reason: rest.error.kind === 'auth' ? 'auth' as const : 'quota' as const }] : [];
    });
  }

  cacheKey(query: FlightQuery): string {
    const config = this.provider();
    return statusCacheKey(config.provider, config.gateway, config.key, query);
  }

  /**
   * The first provider that knows the flight answers alone: reports are never merged, which
   * FlightAware forbids and which would leave no single source to credit.
   */
  async getStatus(query: FlightQuery, options: StatusOptions): Promise<StatusResult> {
    const sources = this.sources().filter((source) => !options.only || source.provider === options.only);
    if (!sources.length) throw new ProviderNotConfiguredError('No flight data key is configured');
    if (sources.length === 1) {
      const result = await this.ask(sources[0]!, query, options);
      this.resting.delete(sourceKey(sources[0]!));
      return result;
    }

    let unknown: StatusResult | null = null;
    const errors: unknown[] = [];
    for (const source of sources) {
      const id = sourceKey(source);
      const rest = this.resting.get(id);
      if (rest && rest.until > this.now()) {
        errors.push(rest.error);
        continue;
      }
      try {
        const result = await this.ask(source, query, { ...options, allowStale: false });
        this.resting.delete(id);
        if (result.report) return result;
        unknown ??= result;
      } catch (error) {
        errors.push(error);
        if (error instanceof ProviderError && !(error instanceof BudgetError) && (error.kind === 'auth' || error.kind === 'quota')) {
          this.resting.set(id, { until: this.now() + (error.brief ? BRIEF_REST_MS : REST_MS), error });
        }
      }
    }
    if (options.allowStale && errors.some(isTransient)) {
      for (const source of sources) {
        const entry = this.store.getCacheEntry(statusCacheKey(source.provider, source.gateway, source.key, query), this.now());
        if (entry?.report) return { report: entry.report, cached: true, stale: true, fetchedAt: entry.cachedAt };
      }
    }
    // One provider that answers is enough for the watches to go on.
    if (unknown) return unknown;
    // Of several failures, the one that heals soonest: it decides when the watches try again.
    throw errors.sort((a, b) => severity(a) - severity(b))[0];
  }

  private async ask(provider: ProviderSettings, query: FlightQuery, options: StatusOptions): Promise<StatusResult> {
    const key = statusCacheKey(provider.provider, provider.gateway, provider.key, query);
    const now = this.now();
    const entry = this.store.getCacheEntry(key, now);
    if (entry) {
      const ttl = options.maxAgeMs ?? freshnessTtl(entry.report, now);
      if (now - entry.cachedAt <= ttl) return { report: entry.report, cached: true, stale: false, fetchedAt: entry.cachedAt };
    }
    try {
      let pending = this.pending.get(key);
      if (!pending) {
        pending = this.fetchStatus(key, query, options, provider).finally(() => this.pending.delete(key));
        this.pending.set(key, pending);
      }
      return await pending;
    } catch (error) {
      if (options.allowStale && entry?.report && isTransient(error)) {
        return { report: entry.report, cached: true, stale: true, fetchedAt: entry.cachedAt };
      }
      throw error;
    }
  }

  private async fetchStatus(key: string, query: FlightQuery, options: StatusOptions, provider: ProviderSettings): Promise<StatusResult> {
    const now = this.now();
    const get: StatusFetch = async (url, init) => {
      // Counted per request: one answer can take several, or none for a date the provider does not cover.
      this.takeBudget(provider, options);
      // A redirect would carry the key header to another host: refuse it.
      const response = await this.fetcher(url, { headers: init.headers, redirect: 'error', signal: AbortSignal.timeout(15_000) });
      return { status: response.status, json: () => response.json() as Promise<unknown> };
    };
    const request = { key: provider.key, flightNumber: query.number, date: query.date, from: query.from, to: query.to };
    let report: FlightStatusReport | null;
    switch (provider.provider) {
      case 'aerodatabox':
        report = await fetchAeroDataBoxStatus({ ...request, gateway: provider.gateway }, get);
        break;
      case 'flightaware':
        report = await fetchFlightAwareStatus({ ...request, now }, get);
        break;
      case 'airlabs':
        report = await fetchAirLabsStatus({ ...request, now }, get);
        break;
    }
    const fetchedAt = this.now();
    if (report) report = { ...report, fetchedAt };
    this.store.setCacheEntry(key, report, fetchedAt);
    return { report, cached: false, stale: false, fetchedAt };
  }

  /** Counts the call before it is made, so parallel requests cannot overrun the limits. */
  private takeBudget(provider: ProviderSettings, options: StatusOptions): void {
    const now = this.now();
    if (provider.monthlyCalls > 0 && this.store.providerCalls(now).month >= provider.monthlyCalls) {
      throw new BudgetError('The monthly flight data limit of this instance is reached');
    }
    if (!options.automatic && provider.dailyCallsPerUser > 0 && this.store.providerCalls(now, options.userId).today >= provider.dailyCallsPerUser) {
      throw new BudgetError('The daily flight data limit of this account is reached');
    }
    this.store.countProviderCall(now, options.userId);
  }
}

export function providerHttpStatus(error: unknown): { status: number; code: string; message: string } {
  if (error instanceof ProviderNotConfiguredError) {
    return { status: 503, code: 'provider_not_configured', message: 'No flight data key is configured on this instance' };
  }
  if (error instanceof ProviderError) {
    if (error.kind === 'auth') return { status: 502, code: 'provider_auth_failed', message: 'Flight data provider rejected its configured key' };
    if (error.kind === 'quota') return { status: 429, code: 'provider_rate_limited', message: 'Flight data provider rate limit reached' };
    if (error.kind === 'format') return { status: 502, code: 'provider_invalid_response', message: 'Flight data provider returned an invalid response' };
    return { status: 502, code: 'provider_error', message: 'Flight data provider request failed' };
  }
  return { status: 502, code: 'provider_unavailable', message: 'Flight data provider is unavailable' };
}
