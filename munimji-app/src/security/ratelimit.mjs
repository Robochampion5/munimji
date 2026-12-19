// shortcut: in-memory only, so limits reset on restart and are per process; upgrade to a shared store if the server ever runs as several processes.
export function createRateLimiter({ limit = 30, windowMs = 60000, now = Date.now, maxKeys = 10000 } = {}) {
  // Map keeps insertion order, so the first key is the oldest one.
  const hits = new Map();

  const sweep = (t) => {
    for (const [key, stamps] of hits) {
      if (stamps.length === 0 || stamps[stamps.length - 1] <= t - windowMs) hits.delete(key);
    }
  };

  return {
    take(key) {
      if (limit === Infinity) return { ok: true, remaining: Infinity, retryAfterMs: 0 };
      const t = now();
      let stamps = hits.get(key);
      if (stamps) {
        hits.delete(key);
        stamps = stamps.filter((s) => s > t - windowMs);
      } else {
        if (hits.size >= maxKeys) sweep(t);
        while (hits.size >= maxKeys) hits.delete(hits.keys().next().value);
        stamps = [];
      }
      if (stamps.length >= limit) {
        hits.set(key, stamps);
        return { ok: false, remaining: 0, retryAfterMs: Math.max(0, stamps[0] + windowMs - t) };
      }
      stamps.push(t);
      hits.set(key, stamps);
      return { ok: true, remaining: limit - stamps.length, retryAfterMs: 0 };
    },
    reset() {
      hits.clear();
    },
    size() {
      return hits.size;
    },
  };
}
