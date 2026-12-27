import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ProviderError } from '../src/flights/aerodatabox.ts';
import { FlightStatusService, NOT_FOUND_TTL_MS } from '../src/flights/status-service.ts';
import { FakeNetwork, HOUR, MINUTE, flightBody, jsonResponse, flightStore, provider, tp123, userId } from './helpers.ts';

function setup(start: number) {
  const clock = { now: start };
  const network = new FakeNetwork();
  const { store, close } = flightStore();
  const service = new FlightStatusService(() => provider, store, network.fetch, () => clock.now, async () => undefined);
  return { clock, network, store, close, service };
}

test('cache entries expire within the seven day provider licence window', async () => {
  const { clock, network, store, close, service } = setup(Date.parse('2026-12-20T08:00:00Z'));
  network.provider = () => jsonResponse(flightBody({ departureAt: Date.parse('2026-12-31T09:00:00Z') }));
  try {
    await service.getStatus(tp123, { userId });
    clock.now += 8 * 24 * HOUR;
    assert.equal(store.getCacheEntry(service.cacheKey(tp123), clock.now), null);
    await service.getStatus(tp123, { userId });
    assert.equal(network.providerCalls, 2);
  } finally {
    close();
  }
});

test('a flight days ahead is served from the cache for hours, not for the whole retention period', async () => {
  const { clock, network, store, close, service } = setup(Date.parse('2026-12-10T08:00:00Z'));
  network.provider = () => jsonResponse(flightBody({ departureAt: Date.parse('2026-12-21T09:00:00Z') }));
  try {
    await service.getStatus(tp123, { userId });
    clock.now += 6 * HOUR;
    assert.equal((await service.getStatus(tp123, { userId })).cached, true);
    clock.now += 7 * HOUR;
    assert.equal((await service.getStatus(tp123, { userId })).cached, false);
    assert.equal(network.providerCalls, 2);
  } finally {
    close();
  }
});

test('near departure the cache is only fresh for a few minutes', async () => {
  const departureAt = Date.parse('2026-12-21T09:00:00Z');
  const { clock, network, store, close, service } = setup(departureAt - 2 * HOUR);
  let gate = '10';
  network.provider = () => jsonResponse(flightBody({ departureAt, gate }));
  try {
    assert.equal((await service.getStatus(tp123, { userId })).report?.departure.gate, '10');
    gate = '44';
    clock.now += 3 * MINUTE;
    assert.equal((await service.getStatus(tp123, { userId })).report?.departure.gate, '10');
    clock.now += 5 * MINUTE;
    const refreshed = await service.getStatus(tp123, { userId });
    assert.equal(refreshed.cached, false);
    assert.equal(refreshed.report?.departure.gate, '44');
    assert.equal(refreshed.fetchedAt, clock.now);
    assert.equal(refreshed.report?.fetchedAt, clock.now);
  } finally {
    close();
  }
});

test('a "flight not found" answer is cached briefly', async () => {
  const { clock, network, store, close, service } = setup(Date.parse('2026-12-20T08:00:00Z'));
  network.provider = () => new Response(null, { status: 204 });
  try {
    assert.equal((await service.getStatus(tp123, { userId })).report, null);
    clock.now += 10 * MINUTE;
    const again = await service.getStatus(tp123, { userId });
    assert.equal(again.report, null);
    assert.equal(again.cached, true);
    assert.equal(network.providerCalls, 1);
    clock.now += NOT_FOUND_TTL_MS;
    await service.getStatus(tp123, { userId });
    assert.equal(network.providerCalls, 2);
  } finally {
    close();
  }
});

test('a stale report is only served on transient provider failures when allowed', async () => {
  const departureAt = Date.parse('2026-12-21T09:00:00Z');
  const { clock, network, store, close, service } = setup(departureAt - HOUR);
  network.provider = () => jsonResponse(flightBody({ departureAt }));
  try {
    const first = await service.getStatus(tp123, { userId });
    clock.now += 30 * MINUTE;
    network.provider = () => jsonResponse({}, 429);
    const stale = await service.getStatus(tp123, { userId, allowStale: true });
    assert.equal(stale.stale, true);
    assert.equal(stale.fetchedAt, first.fetchedAt);
    await assert.rejects(service.getStatus(tp123, { userId }), ProviderError);
    network.provider = () => jsonResponse({}, 401);
    await assert.rejects(service.getStatus(tp123, { userId, allowStale: true }), ProviderError);
  } finally {
    close();
  }
});
