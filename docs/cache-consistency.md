# Cache consistency and recovery

## Committed write ordering

The API completes the PostgreSQL statement first, then overwrites the Redis generation pointer with a fresh random UUID. An acknowledgeable rotation before the mutation response makes old product detail, category, pagination, demo, and negative entries unreachable to later requests. A read that captured an old generation can complete and populate only that generation. Old values expire naturally. Concurrent writers each rotate after their commit. Rotations order cache visibility by fresh tokens, and database row locks serialize conflicting statements. An older writer rotating later causes an extra cold start.

```mermaid
sequenceDiagram
  participant Reader
  participant Redis
  participant DB as PostgreSQL
  participant Writer
  Reader->>Redis: Read generation G1
  Reader->>DB: Read stock 1
  Writer->>DB: Commit stock 42
  Writer->>Redis: SET generation G2
  Reader->>Redis: Fill detail under G1
  Reader->>Redis: Next request reads G2
  Reader->>DB: Reload stock 42
```

Run `npm run example -- race` to reproduce the unsafe delete-and-refill race alongside the generation-protected read. The integration test pauses a real PostgreSQL-backed HTTP read after it captures a snapshot, completes two writes, and releases the old reader. The overlapping read can return the earlier row. The later read uses the current generation.

## Failure and expiry

There is a window between database commit and Redis invalidation. If invalidation fails, the committed write still succeeds. Clients can receive stale data until a later rotation or expiry. Expiry is anchored to the beginning of the database load. Fixed mode uses the jittered TTL, and sliding mode sets a hard deadline of four times the initial jittered TTL. Negative entries never slide. Clocks should be synchronized across process and Redis hosts. Mutations made directly in PostgreSQL require a rotation or an expiry strategy. Rotate explicitly before re-enabling a shared cache after writing through an instance with caching disabled.

The reconnect loop uses bounded exponential delay up to three seconds and disables offline queuing. Cache operations have a wall-clock response budget. Abort cancels pending commands when possible. Commands already sent may complete after the caller falls back, so writes use absolute expiries and unique generations. A missing generation initializes atomically with `SET NX`; random generation tokens prevent accidentally reusing surviving keys after eviction. Malformed payloads are treated as misses and replaced after a successful load. A Redis restart with the supplied no-persistence settings starts cold.

For stronger requirements such as price execution or enforcing stock on checkout, query PostgreSQL with the necessary transaction and conditional constraints. For reliable asynchronous invalidation across outages, consider a transactional outbox and a retrying worker. The project implements bounded eventual consistency under failure, and read-after-write for reads started after an acknowledged healthy rotation on a stable Redis primary.
