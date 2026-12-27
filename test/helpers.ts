/** Shared fixtures: no real network, injected clock. */
import { Database } from '../src/database.ts';
import { FlightStatusService, type ProviderSettings } from '../src/flights/status-service.ts';
import { FlightStore } from '../src/flights/store.ts';
import { WatchService, type WatchLimits } from '../src/flights/watches.ts';

export const flightDate = '2026-12-21';
export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;

export interface FlightOptions {
  departureAt: number;
  arrivalAt?: number;
  status?: string;
  gate?: string;
  terminal?: string;
  delayMinutes?: number;
  from?: string;
  to?: string;
}

/** An AeroDataBox `/flights/number/...` body with one leg. */
export function flightBody(options: FlightOptions): unknown[] {
  const { departureAt, arrivalAt = departureAt + 2 * HOUR } = options;
  const depEstimated = departureAt + (options.delayMinutes ?? 0) * MINUTE;
  return [{
    number: 'TP 123',
    status: options.status ?? 'Expected',
    lastUpdatedUtc: new Date(departureAt - HOUR).toISOString(),
    departure: {
      airport: { iata: options.from ?? 'LIS', icao: 'LPPT', name: 'Lisbon' },
      scheduledTime: { utc: new Date(departureAt).toISOString(), local: new Date(departureAt).toISOString() },
      revisedTime: { utc: new Date(depEstimated).toISOString(), local: new Date(depEstimated).toISOString() },
      terminal: options.terminal ?? '1',
      gate: options.gate ?? '10',
    },
    arrival: {
      airport: { iata: options.to ?? 'OPO', icao: 'LPPR', name: 'Porto' },
      scheduledTime: { utc: new Date(arrivalAt).toISOString(), local: new Date(arrivalAt).toISOString() },
      revisedTime: { utc: new Date(arrivalAt).toISOString(), local: new Date(arrivalAt).toISOString() },
      terminal: '2',
      gate: 'A1',
    },
    airline: { name: 'Test Air', iata: 'TP', icao: 'TAP' },
  }];
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** Routes requests to a scripted AeroDataBox and Expo Push Service, and records them. */
export class FakeNetwork {
  providerCalls = 0;
  providerUrls: string[] = [];
  providerHeaders: Record<string, string>[] = [];
  pushes: Array<Record<string, unknown>> = [];
  provider: (url: string) => Response | Promise<Response> = () => jsonResponse([]);
  push: (message: Record<string, unknown>) => Response | Promise<Response> = () =>
    jsonResponse({ data: { status: 'ok', id: 'ticket' } });

  readonly fetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith('https://exp.host')) {
      const message = JSON.parse(String(init?.body)) as Record<string, unknown>;
      this.pushes.push(message);
      return this.push(message);
    }
    this.providerCalls += 1;
    this.providerUrls.push(url);
    this.providerHeaders.push({ ...(init?.headers as Record<string, string> | undefined) });
    return this.provider(url);
  };
}

export const provider: ProviderSettings = { provider: 'aerodatabox', key: 'provider-test-key', gateway: 'direct', monthlyCalls: 0, dailyCallsPerUser: 0 };
export const userId = 'user-1';
export const deviceId = 'phone-1';

/** An in-memory database with the owner and the phones that watches refer to. */
export function flightStore(): { store: FlightStore; close: () => void } {
  const database = new Database(':memory:');
  database.run("INSERT INTO users (id, email, name, role, created_at) VALUES ('user-1', 'a@example.org', 'A', 'admin', 0)");
  for (const n of [1, 2, 3, 4, 5]) {
    database.run('INSERT INTO devices (id, user_id, name, token_hash, created_at) VALUES (?, ?, ?, ?, 0)', `phone-${n}`, userId, `Phone ${n}`, `hash-${n}`);
  }
  return { store: new FlightStore(database), close: () => database.close() };
}

export function watchHarness(start: number, limits?: WatchLimits) {
  const clock = { now: start };
  const network = new FakeNetwork();
  const { store, close } = flightStore();
  const errors: string[] = [];
  const settings = { ...provider };
  const status = new FlightStatusService(() => settings, store, network.fetch, () => clock.now, async () => undefined);
  const watches = new WatchService(store, status, {
    fetcher: network.fetch,
    now: () => clock.now,
    onError: (message) => errors.push(message),
    limits: limits && (() => limits),
  });
  return { clock, network, store, close, status, watches, errors, settings };
}

export const tp123 = { number: 'TP123', date: flightDate, from: 'LIS', to: 'OPO' };
export const pushToken = (n = 1) => `ExpoPushToken[device${n}abcdef]`;
