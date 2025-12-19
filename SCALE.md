# Scale Plan 

## Data Model & Indexes

### Current

```sql
CREATE TABLE signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_user_created ON signals(user_id, created_at);
```

### Scaling Approach

* Move to PostgreSQL for better write concurrency (SQLite: ~1–2k writes/sec; PostgreSQL: 10k+ writes/sec).
* Keep existing indexes; `idempotency_key` already UNIQUE.
* Optional: composite index `(created_at, type)` for analytics.
* Archive signals older than 1 year; consider partitioning by date.

---

## Idempotency

### Current

* `insertSignalAtomic()` uses SQL `ON CONFLICT(idempotency_key) DO NOTHING`.
* Returns existing record if the key already exists.

### Scaling

* Works across multiple instances.
* Database enforces global uniqueness.
* Transaction ensures atomicity between insert and fetch.

---

## Rate Limiting

### Current

* In-memory Map (`counters`) per instance.
* Limitation: multi-instance scaling breaks limits.

### Scaling

* Store rate limit state in database(user_id, count, window_start ) so that there is shared state across all instances.
* Each request updates `rate_limits` table atomically via transaction(ensures atomicity).
* Ensures consistent limits across all app instances.

**Trade-offs:**
* ✅ Simple, consistent, uses existing DB infrastructure
* ⚠️ Adds extra latency per request
* Future: Consider Redis for >10k RPS for faster lookups

---

## Observability

### Current

* Logs include userId, errors, retries.

### Scaling

* Add metrics: request counts, latencies, signals created, rate limit hits, DB errors.
* Centralized logs with request IDs for tracing.
* Alert rules: high error rate, latency spikes, DB errors, unusual rate limit hits.

---

## Failure Modes

### CURRENTLY:
* Up to 3 retry attempts
* Returns 503 on persistent failures

### Failure Scenarios

1. **Database Down**
   - All retries fail → return 503
   - Clients can retry with same idempotency key
   - Health check fails → instance removed
   - Alert triggered immediately

2. **Database Slow**
   - Requests queue → timeout or succeed
   - Metrics show high latency
   - May trigger circuit breaker

3. **Partial Writes**
   - Retries handle transient errors
   - After 3 attempts → return 503
   - Idempotent retries allowed
   - Eventually consistent

4. **Network Partition**
   - Some instances can’t reach DB → fail health check
   - Traffic routed to healthy instances
   - Unhealthy instances auto-restart

## 10k RPS Design Sketch

### Architecture

```
       ┌──────────────┐
       │ Load Balancer│
       └──────┬───────┘
              │
 ┌────────────┼────────────┐
 │            │            │
App Instance  App Instance  App Instance
 (10–12)       (10–12)       (10–12)
              │
              └──────────────┐
                             │
                       ┌─────▼─────┐
                       │PostgreSQL │
                       │ Primary   │
                       └─────┬─────┘
                             │
                        ┌────▼────┐
                        │Replica  │
                        │(Read)   │
                        └─────────┘
```

### Key Points

* Horizontal scaling: 10–12 stateless Node.js instances.
* Database: PostgreSQL primary for writes; 1–2 replicas for reads.
* Rate limiting: database-backed for consistency.
* Caching: optional in-memory cache per instance for frequent reads.
* Monitoring & alerts: metrics, logs, health checks.

### Expected Performance

* Each instance ~1k RPS; total ~10k RPS.
* Database primary handles writes; replicas serve reads.

### Scaling Strategy

1. Phase 1: 3–4 instances, single PostgreSQL.
2. Phase 2: 6–8 instances, PostgreSQL + 1 replica.
3. Phase 3: 10–12 instances, PostgreSQL + 2 replicas, full monitoring.

**Decisions**

* PostgreSQL: write concurrency, replication, pooling.
* DB for rate limiting: shared, atomic, simple.
* Horizontal scaling: fault-tolerant, cost-effective.
