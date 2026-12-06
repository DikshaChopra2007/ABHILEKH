// Flood protection for authentication-failure audit rows
// (AUDIT_AND_SECURITY_DESIGN §2.4): at most one row per key (source IP, or
// subject) and reason per window; the next row carries how many were
// suppressed in between. In memory: one instance (AD-11). Bounded in size.
export class DenialWindow {
  private readonly entries = new Map<string, { windowStart: number; suppressed: number }>();

  constructor(private readonly windowMs = 60_000, private readonly maxKeys = 10_000) {}

  /** Returns whether to record now, and the number suppressed since the last recorded row. */
  hit(key: string, now = Date.now()): { record: boolean; suppressedSincePrevious: number } {
    const e = this.entries.get(key);
    if (e && now - e.windowStart < this.windowMs) {
      e.suppressed++;
      return { record: false, suppressedSincePrevious: 0 };
    }
    const suppressedSincePrevious = e?.suppressed ?? 0;
    this.entries.delete(key);
    if (this.entries.size >= this.maxKeys) this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(key, { windowStart: now, suppressed: 0 });
    return { record: true, suppressedSincePrevious };
  }
}
