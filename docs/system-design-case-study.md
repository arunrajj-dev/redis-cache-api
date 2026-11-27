# Designing a Redis-Cached Read-Heavy REST API

## Problem and requirements

Repeated public catalog lookups consume PostgreSQL capacity. The system must serve product details, stable paginated lists, categories, and development-only mutations while maintaining acceptable freshness. The design assumes reads dominate writes, for example 95% reads as a design input. Requests should remain available during Redis outages when PostgreSQL responds, with bounded Redis waits, observable fallbacks, and deterministic failure experiments. The supplied dataset has 1,000 synthetic rows.

## System architecture

```mermaid
flowchart LR
  U[HTTP client] --> E[Express catalog]
  E --> M[Metrics and structured logs]
  E --> S[Catalog service]
  S --> R[(Redis)]
  S --> P[(PostgreSQL)]
```

The products table stores a UUID, name, description, integer price in INR minor units, currency, category, stock, and UTC timestamps. Stable UUID ordering makes pagination reproducible, with an index on category and UUID. Cache keys include namespace, schema version, generation, and canonical query dimensions. Category and list defaults are 60 seconds, detail is 300 seconds, and negative results are 10 seconds before jitter. PostgreSQL is authoritative.

## Cache hit

```mermaid
sequenceDiagram
  Client->>API: GET product
  API->>Redis: Get generation and detail
  Redis-->>API: Valid product envelope
  API-->>Client: 200 JSON
```

## Cache miss

```mermaid
sequenceDiagram
  Client->>API: GET product
  API->>Redis: Lookup versioned key
  Redis-->>API: Missing
  API->>PostgreSQL: SELECT by UUID
  PostgreSQL-->>API: Product or absence
  API->>Redis: Fill with TTL
  API-->>Client: 200 or 404
```

## Cache-aside request flow

```mermaid
flowchart TD
  A[Validate and normalize] --> B[Find generation and cache entry]
  B --> C{Valid entry?}
  C -->|Yes| D[Return product, list or cached 404]
  C -->|No| E[Join or start versioned load]
  E --> F[Query PostgreSQL]
  F --> G[Attempt cache fill and return]
```

## Product update and invalidation

```mermaid
sequenceDiagram
  Client->>API: PATCH stock or category
  API->>PostgreSQL: Commit UPDATE
  PostgreSQL-->>API: Updated row
  API->>Redis: Replace generation UUID
  Redis-->>API: Acknowledge rotation
  API-->>Client: 200 updated row
```

## Cache stampede

```mermaid
flowchart LR
  A[Popular key expires] --> B[20 requests miss]
  B --> C[20 SQL queries if every request loads]
```

## Single-flight deduplication

```mermaid
flowchart LR
  A[Concurrent misses for the same versioned key] --> B[One in-flight promise]
  B --> C[One SQL read and cache fill]
  C --> D[Result shared with waiters]
```

## Redis failure fallback

```mermaid
sequenceDiagram
  Client->>API: GET product
  API->>Redis: Bounded cache lookup
  Redis--xAPI: Error or timeout
  API->>PostgreSQL: SELECT by UUID
  PostgreSQL-->>API: Product
  API-->>Client: 200 JSON
```

## Strategy comparison

| Approach      | Advantage                                          | Cost                                                            |
| ------------- | -------------------------------------------------- | --------------------------------------------------------------- |
| Database-only | Simple consistency and operations                  | Repeated reads consume database resources                       |
| Cache-aside   | Caches accessed keys and tolerates Redis loss      | Cold fills and cross-store invalidation                         |
| Write-through | Warms the updated representation on the write path | Extra write latency and coordination for derived lists          |
| Write-behind  | Acknowledges buffered writes quickly               | Durable queue and replay ordering are needed to avoid data loss |

Cache-aside fits a popular-read workload with a reconstructible cache. Making PostgreSQL authoritative keeps Redis off the critical durability path. Healthy generation rotation gives later readers fresh data after writes, and concurrent reads can still observe earlier values. Failed invalidation permits temporary divergence. Global generation rotation trades simplicity for broad churn. With a write-heavy workload, move to units of invalidation that match dependencies, for example detail, specific categories, and catalog pages.

Each replica has its own coalescing map and metrics. Use aggregated metrics, memory budgets, load shedding, and a strategy for hot keys across replicas before scaling. TTL and eviction address freshness and capacity separately. Cache memory should be measured using representative payloads and an isolated eviction fixture. The loopback benchmark compares query counts and latency distributions across cold, warm, concurrent, expiration, outage, and mutation scenarios. Local numbers are workload-specific and exclude normal production network costs. This project also omits authenticated external writes, durable invalidation retries, cache replication, and production monitoring export.

See [consistency](cache-consistency.md), [stampedes](cache-stampede.md), [strategies](caching-strategies.md), and [benchmark instructions](benchmarking.md).
