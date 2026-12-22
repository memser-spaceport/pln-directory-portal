/**
 * Work done or started a short time ago, by key. Callers that ask for the same key at once share one run. A result is
 * kept for `ttlMs` from the start of its run, at most `max` of them, and the oldest goes first. Failed work is not kept.
 */
export class RecentPromises<T> {
  /** Oldest first: a key is always added at the end. */
  private readonly entries = new Map<string, { startedAt: number; result: Promise<T> }>();

  constructor(private readonly ttlMs: number, private readonly max: number) {}

  get(key: string, work: () => Promise<T>): Promise<T> {
    const known = this.entries.get(key);
    if (known && Date.now() - known.startedAt < this.ttlMs) return known.result;

    const entry = { startedAt: Date.now(), result: work() };
    this.entries.delete(key);
    this.entries.set(key, entry);
    if (this.entries.size > this.max) {
      const [oldest] = this.entries.keys();
      this.entries.delete(oldest);
    }
    entry.result.catch(() => {
      if (this.entries.get(key) === entry) this.entries.delete(key);
    });
    return entry.result;
  }
}
