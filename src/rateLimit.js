const RATE_LIMIT_PER_MIN = Number(process.env.RATE_LIMIT_PER_MIN || 5);
const WINDOW_MS = 60 * 1000;
const CLEANUP_INTERVAL_MS = 5 * 60 * 1000;

const counters = new Map();

/**
 * Check and consume rate limit for a user
 * Synchronous - no mutex needed because JavaScript is single-threaded
 * @param {string} userId - User identifier
 * @param {number} now - Current timestamp in milliseconds
 * @returns {{ok: boolean, remaining: number, resetMs: number}}
 */
export function checkAndConsume(userId, now) {
  let state = counters.get(userId);

  // Reset window if expired
  if (!state || now >= state.resetAt) {
    state = { count: 0, resetAt: now + WINDOW_MS };
    counters.set(userId, state);
  }

  // Check if limit exceeded
  if (state.count >= RATE_LIMIT_PER_MIN) {
    return {
      ok: false,
      remaining: 0,
      resetMs: state.resetAt - now
    };
  }

  // Consume one request slot
  state.count++;
  return {
    ok: true,
    remaining: RATE_LIMIT_PER_MIN - state.count,
    resetMs: state.resetAt - now
  };
}

/**
 * Cleanup expired entries to prevent memory leaks
 */
function cleanupOldEntries() {
  const now = Date.now();
  for (const [userId, state] of counters.entries()) {
    if (now > state.resetAt + WINDOW_MS) {
      counters.delete(userId);
    }
  }
}

// Run cleanup periodically
setInterval(cleanupOldEntries, CLEANUP_INTERVAL_MS);