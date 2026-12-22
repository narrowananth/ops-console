/**
 * A value read from the host that is slow to read (a `scutil`, a DNS lookup, a PowerShell query): the last value comes
 * back at once, and once it is older than `maxAgeMs` a read in the background replaces it. Only the first call waits.
 * A failed read keeps the last value, or the fallback when there is none.
 */
export class StaleWhileRevalidate<T> {
  private value: { at: number; value: T } | null = null;
  private reading: Promise<T> | null = null;

  constructor(
    private readonly load: () => Promise<T>,
    private readonly maxAgeMs: number,
    private readonly fallback: T,
    private readonly now: () => number = Date.now,
  ) {}

  /** The value, waiting only when none was read yet. */
  async get(): Promise<T> {
    if (this.value === null) return this.refresh();
    if (this.now() - this.value.at > this.maxAgeMs) void this.refresh();
    return this.value.value;
  }

  /** The last value without waiting; the fallback before the first read ends. Starts a read when it is stale. */
  peek(): T {
    if (this.value === null || this.now() - this.value.at > this.maxAgeMs) void this.refresh();
    return this.value?.value ?? this.fallback;
  }

  /** Reads again now; calls while one read runs share it. */
  refresh(): Promise<T> {
    this.reading ??= this.load()
      .then(
        (value) => {
          this.value = { at: this.now(), value };
          return value;
        },
        () => {
          this.value = { at: this.now(), value: this.value?.value ?? this.fallback };
          return this.value.value;
        },
      )
      .finally(() => {
        this.reading = null;
      });
    return this.reading;
  }
}
