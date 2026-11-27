# Architecture and operations

The Express process runs on loopback. Product reads use a Redis cache with PostgreSQL as the source of truth. The repository uses parameterized SQL and counts each catalog statement attempted. PostgreSQL has a UUID primary key and a composite index on `(category, id)`. Ordered queries use bounded page sizes and offset pagination. Deep pages still cost PostgreSQL work on misses.

```mermaid
flowchart LR
  Client --> Express
  Express --> Service[Product service]
  Service --> Cache[Versioned cache and single-flight]
  Cache --> Redis
  Cache --> Repo[SQL repository]
  Service --> Repo
  Repo --> PG[(PostgreSQL)]
```

## Data representation

`price_minor` uses PostgreSQL `integer`, constrained to 0–2,147,483,647. The API exposes this value directly as `price` in INR paise. Node-postgres decodes int4 to a JavaScript number, and every value in the supported range is exactly representable. For example, 1017 represents ₹10.17. Clients should format minor units at the display boundary and retain integer arithmetic for money. PostgreSQL timestamps become ISO 8601 UTC strings in both HTTP responses and Redis JSON.

## Key layout

| Resource           | Key after prefix `catalog:v1:`                           |
| ------------------ | -------------------------------------------------------- |
| Generation pointer | `generation`                                             |
| Product detail     | `<generation>:product:<uuid>`                            |
| Catalog page       | `<generation>:list:page:<page>:limit:<limit>`            |
| Category page      | `<generation>:category:<slug>:page:<page>:limit:<limit>` |
| Slow product demo  | `<generation>:demo:product:<uuid>`                       |

Separate namespaces isolate environments and tests. UUIDs are normalized to lowercase. Category slugs are trimmed, lowercased, bounded, and restricted to alphanumeric components joined by hyphens. Page and limit are canonical integers, and SQL ordering is fixed. Changing filters, sorting, locale, or any response-affecting input requires encoding that dimension. Change `v1` when the cached payload schema or key semantics change.

For a private multi-tenant catalog, derive tenant and user scopes from verified identity, authorize before cache lookup, and include the authorization scope and any response-affecting policy revision. Own the generation per tenant and limit key parts to short validated identifiers or a digest of a canonical representation. Shared keys in this API hold public catalog data only.

## Observability

Each request gets a server-generated correlation ID returned as `X-Request-Id`. Structured request records include method, status, and duration. Connection errors log once per failure streak. Command failure logs are rate-limited to one per five seconds per process while error counters count every failed cache operation. Logs omit connection addresses, credentials, payloads, and raw exceptions.

The local statistics endpoint exposes positive and negative hits, misses, Redis-unavailable fallbacks, successful invalidations, failed Redis operations, malformed entries, attempted catalog queries, and mean Redis operation latency. Misses include fallback reads; hits plus misses form the hit-rate denominator. Disabled caching contributes no lookups. Redis operation counts cover logical cache calls, including a generation operation that can issue multiple wire commands. The health SQL probe is outside catalog counts. These process-local counters reset on restart. Server-wide Redis `INFO stats` and `INFO memory` cover all namespaces and clients, and use different scopes.

`GET /health` responds `ok` with a healthy database and either Redis ready or caching disabled, `degraded` when Redis fails and the database responds, and `unavailable` with HTTP 503 when PostgreSQL fails. This readiness-style endpoint probes dependencies. A separate liveness endpoint is appropriate when orchestrator restarts should depend only on process health.
