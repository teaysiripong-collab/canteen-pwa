/**
 * Fixed-window rate limiter kept in this server process's memory.
 *
 * Enough for one app instance (the Docker setup runs one). With several instances behind a load
 * balancer each keeps its own count, so the effective limit multiplies; move the store to Redis
 * or Postgres before scaling out.
 */
export type RateLimitRule = { limit: number; windowMs: number };
export type RateLimitResult = { ok: boolean; remaining: number; retryAfterSeconds: number };

type Bucket = { count: number; resetAt: number };

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private lastSweep = 0;

  constructor(
    private readonly rule: RateLimitRule,
    private readonly now: () => number = Date.now,
    private readonly maxKeys = 50_000,
  ) {}

  /** Counts one attempt for `key` and says whether it is still within the limit. */
  hit(key: string): RateLimitResult {
    const now = this.now();
    this.sweep(now);

    let bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + this.rule.windowMs };
      this.buckets.set(key, bucket);
    }
    bucket.count += 1;

    const ok = bucket.count <= this.rule.limit;
    return {
      ok,
      remaining: Math.max(0, this.rule.limit - bucket.count),
      retryAfterSeconds: ok ? 0 : Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
    };
  }

  /** Forgets a key, e.g. after a successful sign-in. */
  reset(key: string) {
    this.buckets.delete(key);
  }

  private sweep(now: number) {
    // Expired buckets are dropped at most once a window, or at once if the map grows too big —
    // so a flood of distinct keys cannot grow memory without bound.
    if (now - this.lastSweep < this.rule.windowMs && this.buckets.size < this.maxKeys) return;
    this.lastSweep = now;
    for (const [key, bucket] of this.buckets) if (bucket.resetAt <= now) this.buckets.delete(key);
    if (this.buckets.size >= this.maxKeys) this.buckets.clear();
  }
}

/**
 * The client address as the reverse proxy reports it. Only the first X-Forwarded-For hop is
 * used, and only because the app is meant to run behind a proxy that sets it (see the Docker
 * guide); without a proxy the header can be forged, which weakens — but does not remove — the
 * per-account limit on sign-in.
 */
export function clientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || headers.get("x-real-ip")?.trim() || "unknown";
}

export const thaiRetryMessage = (seconds: number) =>
  `ลองบ่อยเกินไป กรุณารออีก ${seconds >= 60 ? `${Math.ceil(seconds / 60)} นาที` : `${seconds} วินาที`} แล้วลองใหม่`;
