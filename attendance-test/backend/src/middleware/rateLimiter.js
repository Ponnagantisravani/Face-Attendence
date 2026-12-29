/**
 * In-memory sliding-window rate limiter designed for college classrooms where
 * 100-300 students share a single campus Wi-Fi NAT IP.
 *
 * Keys are per-account (identifier or authenticated studentId), NEVER strict
 * per-IP, so legitimate classmates on the same Wi-Fi are never blocked.
 */
class KeyedRateLimiter {
  constructor({ maxAttempts, windowMs }) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
    this.buckets = new Map();
  }

  _prune(key, now = Date.now()) {
    const timestamps = this.buckets.get(key) || [];
    const cutoff = now - this.windowMs;
    const recent = timestamps.filter(ts => ts > cutoff);
    if (recent.length === 0) {
      this.buckets.delete(key);
    } else {
      this.buckets.set(key, recent);
    }
    return recent;
  }

  isBlocked(key, now = Date.now()) {
    const recent = this._prune(key, now);
    if (recent.length >= this.maxAttempts) {
      const retryAfterMs = Math.max(1000, recent[0] + this.windowMs - now);
      return { blocked: true, retryAfterSeconds: Math.ceil(retryAfterMs / 1000) };
    }
    return { blocked: false, retryAfterSeconds: 0 };
  }

  recordFailure(key, now = Date.now()) {
    const recent = this._prune(key, now);
    recent.push(now);
    this.buckets.set(key, recent);
    return recent.length;
  }

  reset(key) {
    this.buckets.delete(key);
  }
}

module.exports = { KeyedRateLimiter };
