import { insertSignalAtomic, listSignals } from './db.js';
import { checkAndConsume } from './rateLimit.js';

function nowMs() { return Date.now(); }

/**
 * Retry helper for transient DB failures
 * Implements exponential backoff with jitter
 */
async function retryDb(fn, retries = 3, delayMs = 50) {
  for (let i = 0; i <= retries; i++) {
    try {
      return fn();
    } catch (e) {
      if (e.code === 'SQLITE_BUSY' && i < retries) {
        // Exponential backoff with jitter
        const backoff = delayMs * Math.pow(2, i);
        const jitter = Math.random() * 50;
        await new Promise(r => setTimeout(r, backoff + jitter));
        continue;
      }
      throw e;
    }
  }
}

/**
 * POST /v1/signals - Create a new signal with idempotency support
 */
export async function postSignal(req, reply) {
  const idem = req.headers['idempotency-key'] || null;
  const { userId, type, payload } = req.body || {};

  // Validate input
  if (!userId || !type || typeof payload === 'undefined') {
    return reply.code(400).send({ error: 'invalid_body' });
  }

  // Check rate limit (now properly awaited)
  let rateLimitResult;
  try {
    rateLimitResult = await checkAndConsume(userId, nowMs());
    req.log.info({ rateLimitResult, userId }, 'Rate limit check');
  } catch (e) {
    req.log.error({ err: e, ctx: 'checkAndConsume' });
    // If rate limiter fails, allow request (fail open)
    rateLimitResult = { ok: true, remaining: 0, resetMs: 0 };
  }
  
  const { ok, remaining, resetMs } = rateLimitResult;
  if (!ok) {
    req.log.info({ userId, remaining, resetMs }, 'Rate limit exceeded');
    return reply.code(429).send({ 
      error: 'rate_limited', 
      remaining, 
      resetMs 
    });
  }

  // Insert signal with retry logic
  try {
    const t = nowMs();
    const signal = await retryDb(() => insertSignalAtomic(userId, type, payload, idem, t));
    return signal;
  } catch (e) {
    req.log.error({ err: e, ctx: 'insertSignalAtomic' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}

/**
 * GET /v1/signals - List signals for a user
 */
export async function getSignals(req, reply) {
  const { userId, limit = 20 } = req.query || {};
  
  if (!userId) {
    return reply.code(400).send({ error: 'missing_userId' });
  }

  const lim = Math.min(Number(limit) || 20, 100);

  try {
    const rows = await retryDb(() => listSignals(userId, lim));
    return { items: rows };
  } catch (e) {
    req.log.error({ err: e, ctx: 'listSignals' });
    return reply.code(503).send({ error: 'db_unavailable' });
  }
}