import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CACHE_MAX_AGE_MS } from '../src/flights/store.ts';
import { FOLLOW_UP_OFFSETS_MS, WatchLimitError } from '../src/flights/watches.ts';
import { HOUR, MINUTE, pushToken, flightBody, jsonResponse, tp123, userId, watchHarness, type FlightOptions } from './helpers.ts';

const departureAt = Date.parse('2026-12-21T09:00:00Z');
const arrivalAt = departureAt + 2 * HOUR;
const watchInput = (n = 1, number = 'TP123') => ({ ...tp123, number, userId, deviceId: `phone-${n}`, expoPushToken: pushToken(n), locale: 'en' as const });

function scripted(h: ReturnType<typeof watchHarness>, options: Partial<FlightOptions> = {}) {
  h.network.provider = () => jsonResponse(flightBody({ departureAt, ...options }));
}

/** Follows the watch from check to check until it is deleted (or the step limit is hit). */
async function runUntilGone(h: ReturnType<typeof watchHarness>, id: string, maxSteps = 50): Promise<number> {
  let steps = 0;
  for (let watch = h.store.getWatch(id); watch && steps < maxSteps; watch = h.store.getWatch(id)) {
    h.clock.now = Math.max(h.clock.now, watch.nextCheckAt);
    await h.watches.runDue();
    steps += 1;
  }
  return steps;
}

test('watch checks push localized changes and persist the next checkpoint', async () => {
  const h = watchHarness(departureAt - 5 * HOUR);
  try {
    scripted(h);
    const created = await h.watches.create({ ...watchInput(), locale: 'fr' });
    assert.ok(created?.created);
    const watch = created.watch;
    assert.deepEqual(watch.checkpoints, [departureAt - 3 * HOUR, departureAt - HOUR, arrivalAt]);
    scripted(h, { status: 'Delayed', gate: '12', delayMinutes: 10 });
    h.clock.now = watch.nextCheckAt;
    await h.watches.runDue();
    const saved = h.store.getWatch(watch.id);
    assert.equal(h.network.providerCalls, 2);
    const pushed = h.network.pushes[0];
    assert.equal(pushed?.to, pushToken());
    assert.match(String(pushed?.body), /porte de départ/);
    assert.match(String(pushed?.body), /aerodatabox\.com/);
    assert.match(String(pushed?.title), /vol TP123/);
    assert.equal(saved?.nextCheckIndex, 1);
    assert.equal(saved?.nextCheckAt, departureAt - HOUR);
    assert.equal(saved?.snapshot?.status, 'delayed');
    assert.equal(saved?.snapshotAt, h.clock.now);
    assert.equal(saved?.notified?.departure.gate, '12');
    assert.equal(h.watches.delete(watch.id, userId), true);
    assert.equal(h.store.getWatch(watch.id), null);
  } finally {
    h.close();
  }
});

test('a dead push token removes every watch of that device without polling again', async () => {
  const h = watchHarness(departureAt - 5 * HOUR);
  try {
    scripted(h);
    const first = (await h.watches.create(watchInput(1)))!.watch;
    await h.watches.create(watchInput(1, 'TP124'));
    const other = (await h.watches.create(watchInput(2)))!.watch;
    scripted(h, { gate: '12' });
    h.network.push = (message) => message.to === pushToken(1)
      ? jsonResponse({ data: { status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } } })
      : jsonResponse({ data: { status: 'ok', id: 'ticket' } });
    h.clock.now = first.nextCheckAt;
    await h.watches.runDue();
    assert.equal(h.network.pushes.filter((push) => push.to === pushToken(1)).length, 1);
    assert.equal(h.store.countWatchesForDevice('phone-1'), 0);
    assert.ok(h.store.getWatch(other.id));
    assert.ok(h.errors.some((message) => /invalid token; removed 2 watch\(es\)/.test(message)));

    const calls = h.network.providerCalls;
    h.clock.now += 10 * MINUTE;
    await h.watches.runDue();
    assert.equal(h.network.providerCalls, calls);
  } finally {
    h.close();
  }
});

test('a transient push failure still stores the snapshot and advances; the change is sent at the next check', async () => {
  const h = watchHarness(departureAt - 5 * HOUR);
  try {
    scripted(h);
    const watch = (await h.watches.create(watchInput()))!.watch;
    scripted(h, { gate: '12' });
    h.network.push = () => jsonResponse({}, 503);
    h.clock.now = watch.nextCheckAt;
    await h.watches.runDue();
    let saved = h.store.getWatch(watch.id)!;
    assert.equal(saved.nextCheckAt, departureAt - HOUR);
    assert.equal(saved.snapshot?.departure.gate, '12');
    assert.equal(saved.notified?.departure.gate, '10');
    assert.equal(h.network.providerCalls, 2);

    h.clock.now += 5 * MINUTE;
    await h.watches.runDue();
    assert.equal(h.network.providerCalls, 2);

    h.network.push = () => jsonResponse({ data: { status: 'ok', id: 'ticket' } });
    h.clock.now = saved.nextCheckAt;
    await h.watches.runDue();
    saved = h.store.getWatch(watch.id)!;
    assert.equal(h.network.pushes.length, 2);
    assert.equal(saved.notified?.departure.gate, '12');
    assert.equal(saved.nextCheckAt, arrivalAt);
  } finally {
    h.close();
  }
});

test('a terminal status deletes the watch even when the push fails', async () => {
  const h = watchHarness(departureAt - 5 * HOUR);
  try {
    scripted(h);
    const watch = (await h.watches.create(watchInput()))!.watch;
    scripted(h, { status: 'Canceled' });
    h.network.push = () => jsonResponse({}, 503);
    h.clock.now = watch.nextCheckAt;
    await h.watches.runDue();
    assert.equal(h.network.pushes.length, 1);
    assert.equal(h.store.getWatch(watch.id), null);
  } finally {
    h.close();
  }
});

test('provider errors back off exponentially, never past the next checkpoint, and reset on success', async () => {
  const h = watchHarness(departureAt - 5 * HOUR);
  try {
    scripted(h);
    const watch = (await h.watches.create(watchInput()))!.watch;
    const start = watch.nextCheckAt;
    h.network.provider = () => jsonResponse({}, 500);
    const retries: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      h.clock.now = h.store.getWatch(watch.id)!.nextCheckAt;
      await h.watches.runDue();
      retries.push((h.store.getWatch(watch.id)!.nextCheckAt - h.clock.now) / MINUTE);
    }
    // 5, 10, 20, 40 minutes, then capped by the H-1 checkpoint (start + 2 h).
    assert.deepEqual(retries.slice(0, 4), [5, 10, 20, 40]);
    const capped = h.store.getWatch(watch.id)!;
    assert.equal(capped.nextCheckAt, start + 2 * HOUR);
    assert.equal(capped.nextCheckIndex, 1);
    assert.equal(capped.failureCount, 5);

    scripted(h);
    h.clock.now = capped.nextCheckAt;
    await h.watches.runDue();
    const recovered = h.store.getWatch(watch.id)!;
    assert.equal(recovered.failureCount, 0);
    assert.equal(recovered.nextCheckAt, arrivalAt);
  } finally {
    h.close();
  }
});

test('a provider quota error pauses every watch check for a long backoff', async () => {
  const h = watchHarness(departureAt - 5 * HOUR);
  try {
    scripted(h);
    const first = (await h.watches.create(watchInput(1)))!.watch;
    await h.watches.create(watchInput(1, 'TP124'));
    const before = h.network.providerCalls;
    h.network.provider = () => jsonResponse({}, 429);
    h.clock.now = first.nextCheckAt;
    await h.watches.runDue();
    assert.equal(h.network.providerCalls, before + 1);
    h.clock.now += 30 * MINUTE;
    await h.watches.runDue();
    assert.equal(h.network.providerCalls, before + 1);

    scripted(h);
    h.clock.now = first.nextCheckAt + HOUR + MINUTE;
    await h.watches.runDue();
    assert.equal(h.network.providerCalls, before + 3);
  } finally {
    h.close();
  }
});

test('a rejected provider key disables checks, and expired watches are still removed', async () => {
  const h = watchHarness(departureAt - 30 * MINUTE);
  try {
    scripted(h);
    const watch = (await h.watches.create(watchInput()))!.watch;
    assert.deepEqual(watch.checkpoints, [arrivalAt]);
    h.network.provider = () => jsonResponse({}, 403);
    h.clock.now = watch.nextCheckAt;
    await h.watches.runDue();
    const calls = h.network.providerCalls;
    assert.ok(h.errors.some((message) => /disabled/.test(message)));
    h.clock.now += 2 * HOUR;
    await h.watches.runDue();
    assert.equal(h.network.providerCalls, calls);
    assert.ok(h.store.getWatch(watch.id));
    h.clock.now = watch.expiresAt;
    await h.watches.runDue();
    assert.equal(h.store.getWatch(watch.id), null);
  } finally {
    h.close();
  }
});

test('checkpoints missed during downtime are skipped with a single catch-up check', async () => {
  const h = watchHarness(departureAt - 48 * HOUR);
  try {
    scripted(h);
    const watch = (await h.watches.create(watchInput()))!.watch;
    assert.equal(watch.checkpoints.length, 4);
    h.clock.now = departureAt - 30 * MINUTE;
    await h.watches.runDue();
    await h.watches.runDue();
    h.clock.now += 5 * MINUTE;
    await h.watches.runDue();
    assert.equal(h.network.providerCalls, 2);
    const saved = h.store.getWatch(watch.id)!;
    assert.equal(saved.nextCheckIndex, 3);
    assert.equal(saved.nextCheckAt, arrivalAt);
  } finally {
    h.close();
  }
});

test('an unconfirmed arrival gets a few bounded rechecks, then the watch ends', async () => {
  const h = watchHarness(departureAt - 30 * MINUTE);
  try {
    scripted(h);
    const watch = (await h.watches.create(watchInput()))!.watch;
    await runUntilGone(h, watch.id);
    assert.equal(h.store.getWatch(watch.id), null);
    // Creation, the arrival check, then one call per follow-up.
    assert.equal(h.network.providerCalls, 2 + FOLLOW_UP_OFFSETS_MS.length);
    assert.ok(h.clock.now < arrivalAt + 4 * HOUR);
  } finally {
    h.close();
  }
});

test('provider failures after arrival are bounded the same way', async () => {
  const h = watchHarness(departureAt - 30 * MINUTE);
  try {
    scripted(h);
    const watch = (await h.watches.create(watchInput()))!.watch;
    h.network.provider = () => jsonResponse({}, 500);
    await runUntilGone(h, watch.id);
    assert.equal(h.store.getWatch(watch.id), null);
    assert.equal(h.network.providerCalls, 2 + FOLLOW_UP_OFFSETS_MS.length);
  } finally {
    h.close();
  }
});

test('delays are compared with the last notified value, so a slow drift still notifies', async () => {
  const h = watchHarness(departureAt - 48 * HOUR);
  try {
    let delay = 0;
    h.network.provider = () => jsonResponse(flightBody({ departureAt, delayMinutes: delay }));
    const watch = (await h.watches.create(watchInput()))!.watch;
    const pushesAfter: number[] = [];
    for (const minutes of [4, 8, 12, 16]) {
      delay = minutes;
      h.clock.now = h.store.getWatch(watch.id)!.nextCheckAt;
      await h.watches.runDue();
      pushesAfter.push(h.network.pushes.length);
    }
    assert.deepEqual(pushesAfter, [0, 1, 1, 2]);
    assert.match(String(h.network.pushes[0]?.body), /departure delay/);
  } finally {
    h.close();
  }
});

test('watches on the same flight share one provider call per pass', async () => {
  const h = watchHarness(departureAt - 5 * HOUR);
  try {
    scripted(h);
    const watches = [];
    for (const n of [1, 2, 3]) watches.push((await h.watches.create(watchInput(n)))!.watch);
    assert.equal(h.network.providerCalls, 1);
    scripted(h, { gate: '12' });
    h.clock.now = watches[0]!.nextCheckAt;
    await h.watches.runDue();
    assert.equal(h.network.providerCalls, 2);
    assert.equal(h.network.pushes.length, 3);
  } finally {
    h.close();
  }
});

test('watches are deduplicated per device and capped per device and per instance', async () => {
  const h = watchHarness(departureAt - 5 * HOUR, { perDevice: 2, total: 3 });
  try {
    scripted(h);
    const first = await h.watches.create(watchInput(1));
    const again = await h.watches.create(watchInput(1));
    assert.equal(first?.created, true);
    assert.equal(again?.created, false);
    assert.equal(again?.watch.id, first?.watch.id);
    await h.watches.create(watchInput(1, 'TP124'));
    await assert.rejects(h.watches.create(watchInput(1, 'TP125')), (error: unknown) =>
      error instanceof WatchLimitError && error.scope === 'device');
    await h.watches.create(watchInput(2));
    await assert.rejects(h.watches.create(watchInput(3)), (error: unknown) =>
      error instanceof WatchLimitError && error.scope === 'instance');
    assert.equal(h.store.countWatches(), 3);
  } finally {
    h.close();
  }
});

test('a watch snapshot is dated by its provider fetch, not by the watch creation', async () => {
  const fetchedAt = departureAt - 11 * 24 * HOUR;
  const h = watchHarness(fetchedAt);
  try {
    scripted(h);
    await h.status.getStatus(tp123, { userId });
    h.clock.now += 6 * HOUR;
    const watch = (await h.watches.create(watchInput()))!.watch;
    assert.equal(h.network.providerCalls, 1);
    assert.equal(watch.snapshotAt, fetchedAt);
    assert.equal(watch.notifiedAt, fetchedAt);
    assert.equal(watch.createdAt, fetchedAt + 6 * HOUR);
    h.clock.now = fetchedAt + CACHE_MAX_AGE_MS + MINUTE;
    await h.watches.runDue();
    const purged = h.store.getWatch(watch.id)!;
    assert.equal(purged.snapshot, null);
    assert.equal(purged.notified, null);
  } finally {
    h.close();
  }
});

test('a flight the provider no longer knows keeps the old snapshot and moves on', async () => {
  const h = watchHarness(departureAt - 5 * HOUR);
  try {
    scripted(h);
    const watch = (await h.watches.create(watchInput()))!.watch;
    h.network.provider = () => new Response(null, { status: 204 });
    h.clock.now = watch.nextCheckAt;
    await h.watches.runDue();
    const saved = h.store.getWatch(watch.id)!;
    assert.equal(saved.nextCheckAt, departureAt - HOUR);
    assert.equal(saved.snapshotAt, watch.snapshotAt);
    assert.equal(h.network.pushes.length, 0);
  } finally {
    h.close();
  }
});

test('stop waits for the pass in progress, and a failing pass never rejects', async () => {
  const h = watchHarness(departureAt - 5 * HOUR);
  scripted(h);
  const watch = (await h.watches.create(watchInput()))!.watch;
  let release: () => void = () => undefined;
  h.network.provider = () => new Promise<Response>((resolve) => {
    release = () => resolve(jsonResponse(flightBody({ departureAt, gate: '12' })));
  });
  h.clock.now = watch.nextCheckAt;
  const pass = h.watches.runDue();
  await new Promise((resolve) => setImmediate(resolve));
  let stopped = false;
  const stopping = h.watches.stop().then(() => {
    stopped = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(stopped, false);
  release();
  await stopping;
  await pass;
  assert.equal(h.store.getWatch(watch.id)?.nextCheckAt, departureAt - HOUR);
  h.close();
  await h.watches.runDue();
  assert.ok(h.errors.some((message) => /pass failed/.test(message)));
});
