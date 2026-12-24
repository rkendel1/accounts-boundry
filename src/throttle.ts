/** Attempts per key in a sliding window. In memory: this portal runs as one process, and AuthBoundry has no lockout of its own. */
export class Throttle {
  readonly #hits = new Map<string, number[]>();
  readonly #now: () => number;
  constructor(now: () => number = Date.now) {
    this.#now = now;
  }
  /** Counts an attempt; false when the key is over its limit. */
  allow(key: string, limit: number, windowMs: number): boolean {
    const now = this.#now();
    const recent = (this.#hits.get(key) ?? []).filter((at) => at > now - windowMs);
    const allowed = recent.length < limit;
    if (allowed) recent.push(now);
    this.#hits.set(key, recent);
    if (this.#hits.size > 50_000) for (const [k, hits] of this.#hits) if ((hits.at(-1) ?? 0) < now - 3_600_000) this.#hits.delete(k);
    return allowed;
  }
  clear(key: string) {
    this.#hits.delete(key);
  }
}
