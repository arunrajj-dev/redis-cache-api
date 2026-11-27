# Caching strategies and Redis fundamentals

Run `npm run example -- basics` against the Compose Redis instance. It uses the official Node.js client to exercise `SET`, `GET`, `DEL`, `EXISTS`, `EXPIRE`, `TTL`, `MGET`, `INCR`, `HSET`, and `HGETALL`, as well as list, set, and sorted-set commands. Ten concurrent `INCR` operations yield ten unique increments because each command applies atomically.

| Type       | Commands in the example | Backend use                         |
| ---------- | ----------------------- | ----------------------------------- |
| String     | SET, GET, MGET, INCR    | JSON cache and counters             |
| Hash       | HSET, HGETALL           | Named fields on a small object      |
| List       | RPUSH, LRANGE           | Ordered items with duplicates       |
| Set        | SADD, SMEMBERS          | Unique memberships                  |
| Sorted set | ZADD, ZRANGE            | Ranked membership and score queries |

Redis commonly serves data from memory. RDB persistence writes snapshots, and AOF records write operations for replay with configurable fsync behavior. This Compose cache disables both and rehydrates from PostgreSQL. PostgreSQL owns durable records, uniqueness, index-backed queries, and transactional updates.

## Expiration and capacity

Fixed TTL applies from database load. Default product TTL is 300 seconds, list and category TTL is 60 seconds, and negative TTL is 10 seconds. Each fill samples bounded jitter of ±15% by default, rounds to seconds, and clamps to at least one second. Optional sliding expiry refreshes positive entries on hit, inside a hard deadline. Short TTL reduces stale lifetime but increases misses, and long TTL increases hit opportunity and potential staleness after invalidation failure. Cache only successful `null` results as negative entries. Creating a product rotates the generation so an old 404 becomes unreachable.

TTL expires keys based on time. Eviction frees memory under pressure. `allkeys-lru` approximates least-recently-used across all keys and `allkeys-lfu` favors frequently used keys. `volatile-lru` and `volatile-lfu` limit candidates to keys with expiries and can reject writes when few candidates remain. An allkeys policy can evict the persistent generation pointer and trigger a namespace-wide cold start. Large JSON values increase allocation, network transfer, and parsing costs. Estimate memory from representative values with `MEMORY USAGE`, multiply by the working-set cardinality, and reserve room for fragmentation, churn, and overhead.

Start the isolated fixture and run the memory experiment:

```sh
docker compose --profile memory up -d eviction
npm run example -- memory
docker compose exec eviction redis-cli INFO memory
docker compose exec eviction redis-cli INFO stats
```

The script checks the loopback fixture's policy and memory cap before writing bounded synthetic payloads. It reports payload and Redis memory sizes, observed evictions, and whether a persistent fixture key survived. It asserts that the persistent key survives under volatile policies, then unlinks its own keys. Set the shell variable `EVICTION_POLICY` to `allkeys-lru`, `allkeys-lfu`, `volatile-lru`, or `volatile-lfu` and rerun the two setup and example commands to compare policies. Regression tests independently verify expiration.
