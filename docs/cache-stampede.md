# Cache stampedes

A popular entry expires. If 20 concurrent readers all see the miss while the first database query is still running, the naive cache-aside path can send 20 queries. `npm run example -- D` runs the slow demonstration endpoint with and without deduplication. The real integration test gates the loader until all 20 misses have been observed so the query-count assertion is independent of an arbitrary sleep.

```mermaid
flowchart LR
  subgraph Naive
    A[20 overlapping misses] --> B[20 SQL lookups]
  end
  subgraph Single-flight
    C[20 overlapping misses] --> D[One promise per versioned key]
    D --> E[One SQL lookup and fill]
    E --> F[All waiters receive the result]
  end
```

The promise is keyed by the complete Redis key, including its generation. Waiters share successes and errors. The map removes entries after settlement so failures can be retried. Loads with an unknown cache generation bypass coalescing, so a later fallback cannot join a pre-mutation read. This increases database load during a Redis outage.

Each process owns its own map. Three application replicas can run as many as three overlapping fills for a hot key. Jitter spreads expiry across different keys and single-flight handles simultaneous readers of the same key. A distributed lock can reduce cross-process fills, but needs a unique token, bounded lease, atomic ownership-checked release, and a plan for failover or lease expiry. A lease can expire while the original worker is still active. That design is outside this demo.
