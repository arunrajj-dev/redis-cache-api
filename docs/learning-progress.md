# Caching exercises

The examples start isolated API fixtures with their own Redis namespace and disposable PostgreSQL database. Start the services with `docker compose up -d --wait postgres redis` and install dependencies with `npm ci`. Run `npm run test:integration` to exercise the associated assertions against real services.

| Scenario and objective                   | Run                    | Expected and observed result                                                                                                                                          | Trade-off                                                                             |
| ---------------------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| A. Cache repeated detail reads           | `npm run example -- A` | Two equivalent responses, one miss, one hit, one SQL query. Integration verifies serialization and counters.                                                          | A generation lookup and value lookup still use Redis.                                 |
| B. Refresh stock after a write           | `npm run example -- B` | One rotation followed by a miss returning the new stock. Integration also checks create, delete, and list invalidation.                                               | One update cools the whole catalog.                                                   |
| C. Refresh both sides of a category move | `npm run example -- C` | A repeat read hits, then one rotation makes the row disappear from electronics and appear under books. Integration also verifies pagination and normalized keys.      | Smaller invalidation domains can reduce refills at the cost of tracking dependencies. |
| D. Measure stampede fan-out              | `npm run example -- D` | Twenty concurrent misses made 20 SQL queries without deduplication and one with it. Integration gates the loader for deterministic overlap.                           | Single-flight works per process and waiters share slow or failed loads.               |
| E. Stay available during Redis failure   | `npm run example -- E` | A disconnected client produced one database fallback, followed by a cache hit after reconnect. Integration checks health, command rejection, deadlines, and key loss. | PostgreSQL must absorb loads normally served by Redis.                                |

## Module map

- Fundamentals and persistence in [caching strategies](caching-strategies.md) and `npm run example -- basics`.
- Cache-aside, TTL, and key design in [architecture](architecture.md) and `npm run example -- ttl`.
- Category, product, and list invalidation in scenarios B and C.
- Single-flight and hot-key overlap in [stampedes](cache-stampede.md) and scenario D.
- Negative caching and versioned refill races in `npm run example -- negative` and `npm run example -- race`.
- Redis failure, consistency and recovery in [consistency](cache-consistency.md) and scenario E.
- Real measurements in [benchmarking](benchmarking.md) and `npm run benchmark`.
- Capacity and eviction in [caching strategies](caching-strategies.md) and `npm run example -- memory`.
- Application metrics, server metrics and health in [architecture](architecture.md).
