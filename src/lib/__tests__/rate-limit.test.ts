import { describe, expect, it } from "vitest";
import { RateLimiter, clientIp, thaiRetryMessage } from "../rate-limit";

describe("RateLimiter", () => {
  it("allows up to the limit in a window, then refuses with a retry time", () => {
    let now = 0;
    const limiter = new RateLimiter({ limit: 3, windowMs: 60_000 }, () => now);
    expect([1, 2, 3].map(() => limiter.hit("a").ok)).toEqual([true, true, true]);
    const refused = limiter.hit("a");
    expect(refused.ok).toBe(false);
    expect(refused.retryAfterSeconds).toBe(60);
    now = 30_000;
    expect(limiter.hit("a").retryAfterSeconds).toBe(30);
  });

  it("counts keys separately and starts over after the window", () => {
    let now = 0;
    const limiter = new RateLimiter({ limit: 1, windowMs: 1_000 }, () => now);
    expect(limiter.hit("a").ok).toBe(true);
    expect(limiter.hit("b").ok).toBe(true);
    expect(limiter.hit("a").ok).toBe(false);
    now = 1_000;
    expect(limiter.hit("a").ok).toBe(true);
  });

  it("forgets a key on reset", () => {
    const limiter = new RateLimiter({ limit: 1, windowMs: 1_000 }, () => 0);
    limiter.hit("a");
    limiter.reset("a");
    expect(limiter.hit("a").ok).toBe(true);
  });

  it("does not grow without bound under a flood of distinct keys", () => {
    const limiter = new RateLimiter({ limit: 1, windowMs: 60_000 }, () => 0, 100);
    for (let i = 0; i < 1_000; i++) limiter.hit(`k${i}`);
    expect((limiter as unknown as { buckets: Map<string, unknown> }).buckets.size).toBeLessThanOrEqual(100);
  });
});

describe("RateLimiter.check", () => {
  it("looks without counting", () => {
    const limiter = new RateLimiter({ limit: 2, windowMs: 1_000 }, () => 0);
    expect(limiter.check("a").ok).toBe(true);
    limiter.hit("a");
    expect(limiter.check("a").ok).toBe(true);
    limiter.hit("a");
    expect(limiter.check("a")).toMatchObject({ ok: false, retryAfterSeconds: 1 });
  });
});

describe("clientIp", () => {
  it("trusts only the hop our proxy appended, not what the client sent", () => {
    // The client forged "1.2.3.4"; the proxy appended the real address last.
    expect(clientIp(new Headers({ "x-forwarded-for": "1.2.3.4, 203.0.113.5" }))).toBe("203.0.113.5");
    expect(clientIp(new Headers({ "x-real-ip": "198.51.100.7" }))).toBe("198.51.100.7");
    expect(clientIp(new Headers())).toBeNull();
  });
});

it("phrases the wait in Thai", () => {
  expect(thaiRetryMessage(30)).toContain("30 วินาที");
  expect(thaiRetryMessage(600)).toContain("10 นาที");
});
