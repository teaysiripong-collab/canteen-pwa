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

  /** Says whether `key` is already over the limit, without counting this as an attempt. */
  check(key: string): RateLimitResult {
    const now = this.now();
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now || bucket.count < this.rule.limit) {
      return { ok: true, remaining: this.rule.limit - (bucket && bucket.resetAt > now ? bucket.count : 0), retryAfterSeconds: 0 };
    }
    return { ok: false, remaining: 0, retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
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
 * The client address as our reverse proxy reports it: the LAST X-Forwarded-For entry, which is
 * the one the proxy appended itself. Earlier entries come from the client and can be forged, so
 * they are never used. Without a proxy (local development) the result is null and callers skip
 * address-based limits rather than lump every request into one bucket.
 */
export function clientIp(headers: Headers): string | null {
  const hops = headers.get("x-forwarded-for")?.split(",").map((hop) => hop.trim()).filter(Boolean) ?? [];
  return hops.at(-1) || headers.get("x-real-ip")?.trim() || null;
}

export const thaiRetryMessage = (seconds: number) =>
  `ลองบ่อยเกินไป กรุณารออีก ${seconds >= 60 ? `${Math.ceil(seconds / 60)} นาที` : `${seconds} วินาที`} แล้วลองใหม่`;
