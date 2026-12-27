import { createHash } from 'node:crypto';
import { fetchAeroDataBoxStatus, type AeroDataBoxGateway, type FlightStatusReport, type StatusFetch, type StatusProviderId, ProviderError } from './aerodatabox.ts';
import { fetchAirLabsStatus } from './airlabs.ts';
import type { AircraftPosition } from './aircraft-position.ts';
import { fetchFlightAwareHistory, fetchFlightAwareStatus, fetchFlightAwareTrack } from './flightaware.ts';
import { fetchInbound, type InboundFlight } from './inbound.ts';
import { searchRoute, type RouteFlight } from './route-search.ts';
import type { FlightQuery, FlightStore } from './store.ts';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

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

/** What a provider answered to one question, or the cache for it. */
interface Answer<T> extends Omit<StatusResult, 'report'> {
  value: T | null;
  provider: StatusProviderId;
}

/** One kind of request: every kind shares the cache, the limits and the order of the providers. */
interface Question<T> {
  /** Tells its answers apart in the cache, with the provider and its key. */
  id: readonly string[];
  /** How long an answer is good for. */
  ttl(value: T | null, now: number): number;
  /** Null when this provider does not know. */
  ask(source: ProviderSettings, now: number, get: StatusFetch): Promise<T | null>;
}

export interface RouteDay {
  from: string;
  to: string;
  /** Local departure date. */
  date: string;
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

/** Provider requests counted by this instance; a null limit means there is none. */
export interface UsageLimits {
  /** Those of one account since midnight UTC, its watches included. */
  day: { used: number; limit: number | null };
  /** Those of everyone since the first of the month, UTC. */
  month: { used: number; limit: number | null };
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
  if (TERMINAL.has(report.status)) {
    // On the ground: the gate time, which the logbook keeps, and the belt are still to come.
    const landing = time(report.arrival.gateTime.estimated ?? report.arrival.runwayTime.actual ?? report.arrival.gateTime.scheduled);
    const complete = report.status === 'cancelled' || report.arrival.gateTime.actual !== null;
    return !complete && now - landing < 6 * HOUR ? 10 * MINUTE : 6 * HOUR;
  }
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

/** Changes with what a cached report holds: one kept by an older version would lack its references. */
const CACHE_VERSION = 2;

function cacheKeyOf(source: Pick<ProviderSettings, 'provider' | 'gateway' | 'key'>, id: readonly string[]): string {
  const keyFingerprint = createHash('sha256').update(source.key).digest('hex');
  return createHash('sha256').update([CACHE_VERSION, source.provider, source.gateway, keyFingerprint, ...id].join('|')).digest('hex');
}

const flightId = (query: FlightQuery) => [query.number, query.date, query.from, query.to] as const;

/** GET /flights of FlightAware reaches ten days back; older flights are in its history, on its paid tiers. */
const FLIGHTAWARE_RECENT_DAYS = 9;
const isOld = (date: string, now: number) => Math.floor((now - Date.parse(`${date}T00:00:00Z`)) / DAY) > FLIGHTAWARE_RECENT_DAYS;

const HISTORY_REST_MS = 6 * HOUR;

/** A timetable hardly moves in a day. */
const ROUTE_TTL_MS = 12 * HOUR;
/** AeroDataBox counts two units a request. */
const INBOUND_TTL_MS = { flightaware: 10 * MINUTE, other: 25 * MINUTE };
/** The free AeroDataBox plan answers one request a second, whoever asks. */
const AERODATABOX_GAP_MS = 1100;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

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
  private readonly pending = new Map<string, Promise<Answer<unknown>>>();
  /** Providers left alone for a while, by provider and key: a new key starts afresh. */
  private readonly resting = new Map<string, { until: number; error: ProviderError }>();

  /** FlightAware keys without the paid history, and until when: its refusal says nothing about the key itself, and the plan may change. */
  private readonly withoutHistory = new Map<string, number>();
  private readonly wait: (ms: number) => Promise<void>;
  private nextAeroDataBoxAt = 0;

  constructor(provider: () => ProviderSettings, store: FlightStore, fetcher: typeof fetch = fetch, now: () => number = Date.now, wait = sleep) {
    this.wait = wait;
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

  /** What an account has used and may still use, so that the phone can show it and pace itself. */
  usage(userId: string): UsageLimits {
    const now = this.now();
    const { monthlyCalls, dailyCallsPerUser } = this.provider();
    return {
      day: { used: this.store.providerCalls(now, userId).today, limit: dailyCallsPerUser || null },
      month: { used: this.store.providerCalls(now).month, limit: monthlyCalls || null },
    };
  }

  cacheKey(query: FlightQuery): string {
    return cacheKeyOf(this.provider(), flightId(query));
  }

  async getStatus(query: FlightQuery, options: StatusOptions): Promise<StatusResult> {
    const { value, cached, stale, fetchedAt } = await this.answer(this.usable(options), this.statusOf(query), options);
    return { report: value, cached, stale, fetchedAt };
  }

  /** Flights of a route on a day, to find the number of one. Null when no provider lists any. */
  async searchRoute(route: RouteDay, options: StatusOptions): Promise<{ flights: RouteFlight[]; provider: StatusProviderId } | null> {
    const { value, provider } = await this.answer<RouteFlight[]>(this.usable(options), {
      id: ['route', route.date, route.from, route.to],
      ttl: (flights) => (flights ? ROUTE_TTL_MS : NOT_FOUND_TTL_MS),
      ask: async (source, now, get) => {
        const flights = await searchRoute(source.provider, { ...route, key: source.key, gateway: source.gateway, now }, get);
        return flights.length ? flights : null;
      },
    }, options);
    return value && { flights: value, provider };
  }

  /** The flight its aircraft makes just before, from the provider that answers for the flight itself. */
  async getInbound(query: FlightQuery, options: StatusOptions): Promise<InboundFlight | null> {
    const { report } = await this.getStatus(query, options);
    // Another aircraft may be assigned later: the answer only holds for this one.
    const aircraft = report?.refs?.inbound ?? report?.aircraft?.registration;
    if (!report || !aircraft) return null;
    const { value } = await this.answer<InboundFlight>(this.usable({ ...options, only: report.provider }), {
      id: ['inbound', ...flightId(query), aircraft],
      ttl: () => (report.provider === 'flightaware' ? INBOUND_TTL_MS.flightaware : INBOUND_TTL_MS.other),
      ask: (source, now, get) => fetchInbound(report, { key: source.key, gateway: source.gateway, date: query.date, now }, get),
    }, options);
    return value;
  }

  /** The path a finished flight flew. Only FlightAware has it: for the others, the app reads public ADS-B. */
  async getTrack(query: FlightQuery, options: StatusOptions): Promise<AircraftPosition[] | null> {
    const { report } = await this.getStatus(query, options);
    const id = report?.refs?.flight;
    if (report?.provider !== 'flightaware' || !id || !TERMINAL.has(report.status)) return null;
    const { value } = await this.answer<AircraftPosition[]>(this.usable({ ...options, only: 'flightaware' }), {
      id: ['track', id],
      ttl: (positions) => (positions ? DAY : NOT_FOUND_TTL_MS),
      ask: async (source, now, get) => {
        const old = isOld(query.date, now);
        const positions = await this.withHistory(source, old, () => fetchFlightAwareTrack(source.key, id, old, get));
        return positions?.length ? positions : null;
      },
    }, options);
    return value;
  }

  private statusOf(query: FlightQuery): Question<FlightStatusReport> {
    return {
      id: flightId(query),
      ttl: freshnessTtl,
      ask: (source, now, get) => {
        const request = { key: source.key, flightNumber: query.number, date: query.date, from: query.from, to: query.to, now };
        switch (source.provider) {
          case 'aerodatabox':
            return fetchAeroDataBoxStatus({ ...request, gateway: source.gateway }, get);
          case 'flightaware':
            return isOld(query.date, now)
              ? this.withHistory(source, true, () => fetchFlightAwareHistory(request, get))
              : fetchFlightAwareStatus(request, get);
          case 'airlabs':
            return fetchAirLabsStatus(request, get);
        }
      },
    };
  }

  /** A plan without the history cannot tell: the next provider is asked, and the key stays in use. */
  private async withHistory<T>(source: ProviderSettings, history: boolean, run: () => Promise<T | null>): Promise<T | null> {
    if (!history) return run();
    const id = sourceKey(source);
    if (this.now() < (this.withoutHistory.get(id) ?? 0)) return null;
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof ProviderError) || error.kind !== 'auth') throw error;
      this.withoutHistory.set(id, this.now() + HISTORY_REST_MS);
      return null;
    }
  }

  private usable(options: StatusOptions): ProviderSettings[] {
    const sources = this.sources().filter((source) => !options.only || source.provider === options.only);
    if (!sources.length) throw new ProviderNotConfiguredError('No flight data key is configured');
    return sources;
  }

  /**
   * The first provider that knows answers alone: answers are never merged, which FlightAware forbids
   * and which would leave no single source to credit.
   */
  private async answer<T>(sources: ProviderSettings[], question: Question<T>, options: StatusOptions): Promise<Answer<T>> {
    if (sources.length === 1) {
      const result = await this.ask(sources[0]!, question, options);
      this.resting.delete(sourceKey(sources[0]!));
      return result;
    }

    let unknown: Answer<T> | null = null;
    const errors: unknown[] = [];
    for (const source of sources) {
      const id = sourceKey(source);
      const rest = this.resting.get(id);
      if (rest && rest.until > this.now()) {
        errors.push(rest.error);
        continue;
      }
      try {
        const result = await this.ask(source, question, { ...options, allowStale: false });
        this.resting.delete(id);
        if (result.value) return result;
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
        const entry = this.store.getCacheEntry<T>(cacheKeyOf(source, question.id), this.now());
        if (entry?.value) return { value: entry.value, provider: source.provider, cached: true, stale: true, fetchedAt: entry.cachedAt };
      }
    }
    // One provider that answers is enough for the watches to go on.
    if (unknown) return unknown;
    // Of several failures, the one that heals soonest: it decides when the watches try again.
    throw errors.sort((a, b) => severity(a) - severity(b))[0];
  }

  private async ask<T>(source: ProviderSettings, question: Question<T>, options: StatusOptions): Promise<Answer<T>> {
    const key = cacheKeyOf(source, question.id);
    const now = this.now();
    const entry = this.store.getCacheEntry<T>(key, now);
    const fromCache = (stale: boolean): Answer<T> => ({ value: entry!.value, provider: source.provider, cached: true, stale, fetchedAt: entry!.cachedAt });
    if (entry && now - entry.cachedAt <= (options.maxAgeMs ?? question.ttl(entry.value, now))) return fromCache(false);
    try {
      let pending = this.pending.get(key) as Promise<Answer<T>> | undefined;
      if (!pending) {
        pending = this.fetchAnswer(key, source, question, options).finally(() => this.pending.delete(key));
        this.pending.set(key, pending);
      }
      return await pending;
    } catch (error) {
      if (options.allowStale && entry?.value && isTransient(error)) return fromCache(true);
      throw error;
    }
  }

  private async fetchAnswer<T>(key: string, source: ProviderSettings, question: Question<T>, options: StatusOptions): Promise<Answer<T>> {
    const get: StatusFetch = async (url, init) => {
      // Counted per request: one answer can take several, or none for a date the provider does not cover.
      this.takeBudget(source, options);
      if (source.provider === 'aerodatabox') await this.aeroDataBoxTurn();
      // A redirect would carry the key header to another host: refuse it.
      const response = await this.fetcher(url, { headers: init.headers, redirect: 'error', signal: AbortSignal.timeout(15_000) });
      return { status: response.status, json: () => response.json() as Promise<unknown> };
    };
    let value = await question.ask(source, this.now(), get);
    const fetchedAt = this.now();
    if (value && typeof value === 'object' && 'fetchedAt' in value) value = { ...value, fetchedAt };
    this.store.setCacheEntry(key, value, fetchedAt);
    return { value, provider: source.provider, cached: false, stale: false, fetchedAt };
  }

  private async aeroDataBoxTurn(): Promise<void> {
    const now = this.now();
    const at = Math.max(now, this.nextAeroDataBoxAt);
    this.nextAeroDataBoxAt = at + AERODATABOX_GAP_MS;
    if (at > now) await this.wait(at - now);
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
