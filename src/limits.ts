/** Fixed-window counter in memory. Keys are pruned, so it cannot grow without bound. */
export class RateLimiter {
  private readonly max: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly counters = new Map<string, { startedAt: number; count: number }>();

  constructor(max: number, windowMs: number, now: () => number = Date.now) {
    this.max = max;
    this.windowMs = windowMs;
    this.now = now;
  }

  private current(key: string) {
    const entry = this.counters.get(key);
    if (entry && this.now() - entry.startedAt < this.windowMs) return entry;
    this.counters.delete(key);
    return null;
  }

  /** Seconds to wait before the next attempt, or 0 when one is allowed. */
  retryAfter(key: string): number {
    const entry = this.current(key);
    if (!entry || entry.count < this.max) return 0;
    return Math.max(1, Math.ceil((entry.startedAt + this.windowMs - this.now()) / 1000));
  }

  hit(key: string): void {
    const entry = this.current(key);
    if (entry) {
      entry.count += 1;
      return;
    }
    if (this.counters.size >= 10_000) this.prune();
    this.counters.set(key, { startedAt: this.now(), count: 1 });
  }

  /** Counts one request; returns the seconds to wait when it must be refused. */
  take(key: string): number {
    const wait = this.retryAfter(key);
    if (!wait) this.hit(key);
    return wait;
  }

  reset(key: string): void {
    this.counters.delete(key);
  }

  private prune(): void {
    for (const key of [...this.counters.keys()]) this.current(key);
    // Still full: a flood of distinct keys. Forget the oldest half.
    if (this.counters.size >= 10_000) for (const key of [...this.counters.keys()].slice(0, 5000)) this.counters.delete(key);
  }
}
