import assert from "node:assert/strict";
import { test } from "node:test";
import { createRateLimiter } from "../src/security/ratelimit.mjs";

function clock(start = 1000) {
  let t = start;
  return { now: () => t, advance: (ms) => (t += ms) };
}

test("allows up to limit within the window, then blocks", () => {
  const c = clock();
  const rl = createRateLimiter({ limit: 3, windowMs: 1000, now: c.now });
  assert.deepEqual(rl.take("a"), { ok: true, remaining: 2, retryAfterMs: 0 });
  assert.equal(rl.take("a").remaining, 1);
  assert.equal(rl.take("a").remaining, 0);
  const denied = rl.take("a");
  assert.equal(denied.ok, false);
  assert.equal(denied.remaining, 0);
});

test("retryAfterMs is when the oldest hit leaves the window", () => {
  const c = clock();
  const rl = createRateLimiter({ limit: 2, windowMs: 1000, now: c.now });
  rl.take("a");
  c.advance(300);
  rl.take("a");
  c.advance(200);
  assert.equal(rl.take("a").retryAfterMs, 500); // first hit at 1000 leaves the window at 2000, now 1500
  c.advance(500); // now 2000: first hit expired, one slot free
  assert.deepEqual(rl.take("a").ok, true);
});

test("sliding window: old hits expire one by one", () => {
  const c = clock();
  const rl = createRateLimiter({ limit: 2, windowMs: 1000, now: c.now });
  assert.equal(rl.take("k").ok, true);
  c.advance(600);
  assert.equal(rl.take("k").ok, true);
  c.advance(500); // first hit is 1100ms old, second is 500ms old
  assert.equal(rl.take("k").ok, true);
  assert.equal(rl.take("k").ok, false);
});

test("denied requests do not consume a slot", () => {
  const c = clock();
  const rl = createRateLimiter({ limit: 1, windowMs: 1000, now: c.now });
  rl.take("a");
  for (let i = 0; i < 5; i++) assert.equal(rl.take("a").ok, false);
  c.advance(1000);
  assert.equal(rl.take("a").ok, true);
});

test("per-key isolation", () => {
  const rl = createRateLimiter({ limit: 1, windowMs: 1000, now: clock().now });
  assert.equal(rl.take("phone-1").ok, true);
  assert.equal(rl.take("phone-1").ok, false);
  assert.equal(rl.take("phone-2").ok, true);
});

test("limit Infinity never limits and stores nothing", () => {
  const rl = createRateLimiter({ limit: Infinity, now: clock().now });
  for (let i = 0; i < 1000; i++) assert.equal(rl.take("a").ok, true);
  assert.equal(rl.size(), 0);
});

test("reset clears all keys", () => {
  const rl = createRateLimiter({ limit: 1, windowMs: 1000, now: clock().now });
  rl.take("a");
  rl.take("b");
  assert.equal(rl.size(), 2);
  rl.reset();
  assert.equal(rl.size(), 0);
  assert.equal(rl.take("a").ok, true);
});

test("maxKeys bounds memory: expired keys swept first, then oldest dropped", () => {
  const c = clock();
  const rl = createRateLimiter({ limit: 5, windowMs: 1000, now: c.now, maxKeys: 3 });
  rl.take("old1");
  rl.take("old2");
  c.advance(2000); // both expired
  rl.take("live1");
  rl.take("live2");
  rl.take("live3"); // size would be 4 without a sweep: old keys go first
  assert.equal(rl.size(), 3);
  rl.take("live4"); // no expired keys left: oldest live key is dropped
  assert.equal(rl.size(), 3);
  assert.equal(rl.take("live1").remaining, 4); // dropped, so it starts fresh
});

test("defaults: 30 per minute", () => {
  const rl = createRateLimiter({ now: clock().now });
  for (let i = 0; i < 30; i++) assert.equal(rl.take("a").ok, true);
  assert.equal(rl.take("a").ok, false);
});
