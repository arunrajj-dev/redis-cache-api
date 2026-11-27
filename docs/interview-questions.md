# Redis and caching interview questions

Run shell examples from the repository root with the local services running. Run Redis examples in the disposable local Compose Redis using `docker compose exec redis redis-cli` and paste commands individually. The `interview:` prefix and fixed sample values are for local practice. Use the memory profile for the eviction example.

## 1. What is Redis?

**30-second answer.** Redis is a networked, in-memory data store that supports several data structures and atomic operations.

**2-minute explanation.** A key identifies a value whose type determines which operations are available. The server can expire keys, evict them under memory pressure, and persist them through snapshots or an append-only file. This project stores reconstructible JSON strings and disables persistence for the cache. The application derives each value from PostgreSQL, so clearing Redis increases the miss rate while catalog records remain available.

```redis
SET interview:redis ready EX 60
GET interview:redis
```

**Backend use case.** Cache a frequently viewed product detail.

**Common mistake.** Assuming memory-backed data always survives restart.

**Trade-off.** Memory, persistence, and replication choices affect availability and recovery cost.

**Follow-up.** How do RDB snapshots and AOF differ?

## 2. Why is Redis often used for caching?

**30-second answer.** Redis lets multiple application processes share an in-memory working set and expire entries automatically.

**2-minute explanation.** The useful comparison includes network round trips, payload parsing, and database query work. A hit here requires a generation lookup and a value lookup, then JSON validation. It avoids the SQL read and can free pool capacity even if elapsed request latency is similar. Local loopback measurements give a baseline. Remote placement, hot keys, and large values can change the result.

```sh
npm run benchmark
```

**Backend use case.** Protect PostgreSQL from repeated catalog detail reads.

**Common mistake.** Promising a fixed latency improvement before measuring.

**Trade-off.** Each hit adds Redis network and parsing work, while misses still query the database.

**Follow-up.** What happens to database connection-pool pressure when Redis fails?

## 3. What is the difference between Redis and PostgreSQL?

**30-second answer.** Redis serves compact, key-oriented cache data. PostgreSQL owns durable relational data and enforces constraints.

**2-minute explanation.** The product row has a UUID key, integer price, and category index. PostgreSQL can enforce uniqueness and stock constraints, query rows by arbitrary predicates, and serialize conflicting updates. Redis provides fast typed operations when the client already knows the key and can define its expiry. In this project the cache can be rebuilt; product prices and inventory come from PostgreSQL.

```sh
npm run db:migrate
npm run example -- A
```

**Backend use case.** Keep catalog writes authoritative in PostgreSQL and cache popular reads.

**Common mistake.** Treating a cached inventory number as permission to sell.

**Trade-off.** Caches remove repeat database work while adding invalidation and failure paths.

**Follow-up.** Which stock checks belong in a database transaction?

## 4. What Redis data types do you know?

**30-second answer.** Strings, hashes, lists, sets, and sorted sets cover many common Redis workloads.

**2-minute explanation.** A string can hold serialized JSON or an integer counter. A hash stores named fields. Lists preserve sequence and duplicates. Sets store unique members, and sorted sets give unique members scores for ranking. Choose the type based on operations you need. A JSON string works for an API that reads or replaces the entire product, while a sorted set works for score-ordered reads.

```redis
HSET interview:hash stock 7
RPUSH interview:list a b
SADD interview:set books books
ZADD interview:rank 4 books
ZRANGE interview:rank 0 -1 WITHSCORES
```

**Backend use case.** Store a category leaderboard by score.

**Common mistake.** Assuming a set preserves insertion order.

**Trade-off.** A specialized structure supports server-side operations but may require more encoding and commands to reconstruct an API response.

**Follow-up.** When would you pick a hash over a JSON string?

## 5. What is cache-aside?

**30-second answer.** The application reads the cache first, loads from the source on a miss, and fills Redis with a TTL.

**2-minute explanation.** The application controls cache keys, validation, database fallback, and mutation invalidation. PostgreSQL still handles the write. Here a cache entry belongs to a generation acquired before its load, so an older read can finish after a write without populating the new generation. The cache naturally warms only for data clients request and can be bypassed if Redis is unavailable.

```sh
npm run example -- A
```

**Backend use case.** Serve frequently viewed product descriptions.

**Common mistake.** Forgetting to invalidate category and list views after a write.

**Trade-off.** Hits skip SQL, while cold misses require both cache and database work.

**Follow-up.** How would you address repeated requests for an absent product?

## 6. What is write-through caching?

**30-second answer.** A write-through path updates the cache as part of handling a durable write.

**2-minute explanation.** An application can write PostgreSQL, refresh a known detail representation, and invalidate derived catalog views before acknowledging. This makes a popular detail key warm immediately after changes. The database and Redis have separate failure domains, so successful writes to both stores need a documented ordering and recovery policy. The catalog demo rotates generations instead of eagerly warming every affected view.

```redis
SET interview:through:product '{"stock":7}' EX 60
GET interview:through:product
```

**Backend use case.** Refresh a read-mostly product detail following a durable update.

**Common mistake.** Updating Redis before the durable write and leaving a value for a rejected update.

**Trade-off.** Eager refresh adds cache work to writes and grows complicated with many derived views.

**Follow-up.** How would you handle a committed database write and a failed Redis update?

## 7. What is write-behind caching?

**30-second answer.** Write-behind buffers writes for later durable persistence and acknowledges before the target database update.

**2-minute explanation.** A worker must drain the buffer, retry safely, handle duplicates and ordering, and expose lag. The acknowledgment guarantee comes from the buffer's durability and recovery behavior. A Redis list can illustrate queue operations, but a worker that pops and then crashes can lose the item. PostgreSQL-first catalog writes avoid that failure window for authoritative stock.

```redis
RPUSH interview:buffer '{"id":"example","stock":7}'
LINDEX interview:buffer 0
```

**Backend use case.** Batch updates to a replayable derived counter.

**Common mistake.** Treating an in-memory queue or a destructive pop as durable delivery.

**Trade-off.** Faster acknowledgments can require a durable log, a replay mechanism, and eventual visibility.

**Follow-up.** How do you make the worker idempotent?

## 8. What is a cache hit?

**30-second answer.** A cache hit occurs when Redis returns a usable cached result for the requested key.

**2-minute explanation.** The application validates the envelope, payload, and hard deadline before counting a hit. A negative hit is also a hit: Redis holds a successful earlier observation of absence, so the response is 404 without a fresh SQL query. Existence alone is insufficient if the payload is corrupt, expired, or under an old generation.

```sh
npm run example -- A
npm run example -- negative
```

**Backend use case.** Measure how many repeated detail reads avoid SQL.

**Common mistake.** Counting every Redis GET that returns a string as a hit.

**Trade-off.** Validation costs parsing time and prevents corrupt data from becoming an API response.

**Follow-up.** How do server-side Redis hit counters differ from application hits?

## 9. What is a cache miss?

**30-second answer.** A miss happens when the application cannot use a cached result and loads from the database.

**2-minute explanation.** A missing key can mean cold traffic, expiry, eviction, or a generation change. A malformed envelope also takes the miss path. This implementation counts unavailable-cache reads as misses and records a separate fallback counter so outages can be distinguished from ordinary cold traffic. When caching is disabled, reads bypass cache metrics.

```sh
npm run example -- ttl
```

**Backend use case.** Diagnose whether an increase in SQL reads coincides with expiration.

**Common mistake.** Assuming all misses mean the key never existed.

**Trade-off.** Coalescing reduces duplicate database work while a fill is already in progress.

**Follow-up.** Which miss causes can you infer from metrics?

## 10. What is TTL?

**30-second answer.** Time to live defines how long a cache key remains eligible to serve a value.

**2-minute explanation.** Choose TTLs based on acceptable staleness, query cost, and access frequency. This API assigns detail, list, and negative-result TTLs, with jitter to spread unrelated expirations. Sliding TTL can extend hot entries over multiple reads, so a hard deadline prevents unbounded refresh. Redis may reclaim an entry under memory pressure before TTL elapses.

```redis
SET interview:ttl example EX 30
TTL interview:ttl
```

**Backend use case.** Cache a category page for one minute.

**Common mistake.** Assuming every key will survive until its scheduled expiration.

**Trade-off.** Short TTLs improve the freshness bound but increase cold fills.

**Follow-up.** How do sliding TTL and jitter affect load?

## 11. What is cache invalidation?

**30-second answer.** Invalidation makes existing cache entries ineligible after a change to the underlying data.

**2-minute explanation.** Updating stock affects a product detail and any list or category page containing the row. Changing category also changes membership in the old and new views. The API changes a generation pointer after commit. An old page remains stored until expiry, but subsequent lookups use a different key. This keeps invalidation work independent of the number of pages.

```sh
npm run example -- B
npm run example -- C
```

**Backend use case.** Refresh catalog listings after a product category move.

**Common mistake.** Deleting only the detail key when pages also embed the row.

**Trade-off.** A global rotation is simple and has broad cache churn.

**Follow-up.** When would you use one generation per category?

## 12. Why is cache invalidation difficult?

**30-second answer.** Writers must account for derived views, concurrent in-flight reads, and partial failures across the database and Redis.

**2-minute explanation.** A read can miss Redis and capture an old database row before a writer commits. If the writer deletes a plain key and the reader sets that key afterwards, subsequent reads see the old row again. Anchoring fills to a generation prevents this when rotation succeeds. Redis failure after commit remains an independent coordination problem.

```sh
npm run example -- race
```

**Backend use case.** Handle a slow read overlapping a catalog update.

**Common mistake.** Assuming database-first ordering alone prevents stale refill.

**Trade-off.** Generation rotation protects late fills, while a durable invalidation mechanism adds operational cost.

**Follow-up.** How would a transactional outbox recover a failed rotation?

## 13. What is cache consistency?

**30-second answer.** Cache consistency describes which source-data versions readers are allowed to observe.

**2-minute explanation.** A precise guarantee states when reads begin relative to a committed mutation and whether invalidation succeeded. The demo provides later-request freshness after a healthy generation rotation. An in-flight read can return the version it captured. If Redis accepts a read but a mutation's rotation fails, an earlier value can remain until expiry or a later rotation.

```sh
npm run test:integration -- -t 'paused stale read'
```

**Backend use case.** Document how edits appear during concurrent catalog requests.

**Common mistake.** Claiming strong consistency from a TTL or a Redis write.

**Trade-off.** Freshness guarantees generally require tighter coordination or more database reads.

**Follow-up.** How do failover and replication affect the guarantee?

## 14. What is eventual consistency?

**30-second answer.** Eventual consistency means replicas or derived views converge after writes cease and recovery or refresh completes.

**2-minute explanation.** During divergence, readers may see different versions. In this cache the TTL caps the eligibility of an old value, and the next miss reads authoritative PostgreSQL. A fresh rotation can shorten that period. The exact deadline depends on cache strategy, loaded-value time, jitter, and clock synchronization. Eventual convergence does not imply every client sees every intermediate update.

```sh
npm run example -- ttl
```

**Backend use case.** Let a browse page briefly show older stock if Redis invalidation fails.

**Common mistake.** Equating eventual consistency with immediate read-your-write.

**Trade-off.** Relaxed freshness permits simpler high-availability read paths.

**Follow-up.** Which API operations would require immediate freshness?

## 15. What is negative caching?

**30-second answer.** Negative caching stores a successful observation that the requested resource is absent.

**2-minute explanation.** The cache distinguishes Redis absence from an envelope containing JSON null. A repeat lookup can return 404 without SQL. This works well for repeated invalid read traffic. A newly inserted row with the same ID requires independent invalidation, and database errors must escape the loader rather than being converted into cached absence.

```sh
npm run example -- negative
```

**Backend use case.** Absorb repeated requests for a deleted or unknown product.

**Common mistake.** Caching a database timeout as 404.

**Trade-off.** A short TTL protects the database while limiting stale absence when invalidation fails.

**Follow-up.** How would you bound memory use from random-ID traffic?

## 16. What is a cache stampede?

**30-second answer.** A stampede is a burst of redundant loads after a popular cache entry expires or becomes unreachable.

**2-minute explanation.** Multiple requests can observe the miss while the first source query is still in progress. Every request may try to use a pool slot, so queueing can amplify latency and overlap. The isolated demo compares 20 requests with and without deduplication using a simulated backend delay. The test gates the loader to verify query counts deterministically.

```sh
npm run example -- D
```

**Backend use case.** Prevent a burst after a hot product's TTL expires.

**Common mistake.** Assuming the first request fills Redis before concurrent requests see the miss.

**Trade-off.** The better the hot-key fan-in, the more important the policy for slow shared loads becomes.

**Follow-up.** How can generation rotation trigger a broader stampede?

## 17. How would you prevent a cache stampede?

**30-second answer.** Share one in-flight load for each key and spread unrelated expirations with jitter.

**2-minute explanation.** Single-flight stores a promise for the full versioned key, including generation. Concurrent callers share its result or error, and the map entry is removed after settlement. Jitter separates expiry of different keys. Where the product allows stale data, stale-while-revalidate is another option. Multi-replica deployments may need a bounded lease or additional source protection.

```sh
npm run test:integration -- -t '20-request stampede'
```

**Backend use case.** Reduce pressure on a database pool when a popular product expires.

**Common mistake.** Retaining a rejected promise indefinitely or joining loads across generations.

**Trade-off.** A coalesced slow response can delay every waiter.

**Follow-up.** How would you handle one hot key across ten replicas?

## 18. What is the difference between in-process and distributed locking?

**30-second answer.** In-process coordination shares state in one Node.js process. Distributed coordination covers multiple processes and introduces network and lease failures.

**2-minute explanation.** The demo shares the result of an in-memory promise rather than granting a distributed lease. A distributed lock commonly stores a unique owner token in Redis with an expiry and releases it atomically only when the token matches. The lease can expire while a worker is still active. Correctness-critical writes may require database constraints or fencing.

```sh
npm run example -- D
```

**Backend use case.** Coalesce one replica's expensive product reads.

**Common mistake.** Blindly deleting a lock key from a former lease holder.

**Trade-off.** Local promises are easy to reason about, while leases may reduce cross-replica duplication with more failure cases.

**Follow-up.** What does a fencing token prevent?

## 19. What is Redis SET NX?

**30-second answer.** SET NX writes a key only when it does not exist and reports whether it won.

**2-minute explanation.** Concurrent initialization attempts can offer distinct candidate generation UUIDs. One writer wins the conditional set; losing clients read the current pointer. The command also supports expiry options in the same atomic operation. A lock with SET NX and an expiry still needs ownership checks, and a client timeout can leave the command outcome unknown.

```redis
SET interview:generation first NX EX 30
SET interview:generation second NX EX 30
GET interview:generation
```

**Backend use case.** Initialize a generation without overwriting a concurrent initializer.

**Common mistake.** Doing separate GET and SET operations as a conditional write.

**Trade-off.** One command is atomic on that Redis primary, while reconnect and failover need a separate policy.

**Follow-up.** What should a caller do when SET NX returns nil?

## 20. What is the difference between TTL and eviction?

**30-second answer.** TTL uses time. Eviction uses available memory and the configured policy.

**2-minute explanation.** A key can disappear early if it is an eligible eviction candidate. Redis can also evict a persistent key with an allkeys policy. That can remove the cache generation pointer and force a cold start even if entry keys remain. Cache design should tolerate both events and track memory pressure separately from expiry.

```sh
npm run example -- ttl
npm run example -- memory
```

**Backend use case.** Distinguish cold traffic from sustained eviction churn.

**Common mistake.** Using TTL alone as a strict memory limit.

**Trade-off.** Tighter memory limits control footprint and raise misses under pressure.

**Follow-up.** What happens with volatile eviction if there are no eligible keys?

## 21. What is Redis LRU?

**30-second answer.** Redis approximates least-recently-used eviction by favoring keys that have not been accessed recently.

**2-minute explanation.** Approximation reduces the bookkeeping cost of exact global recency ordering. Policies decide which keys can be considered. Allkeys policies consider persistent keys, while volatile policies only consider keys with expiries. A large recent scan can compete with the existing working set, so real workloads should be measured before choosing a policy.

```redis
CONFIG GET maxmemory-policy
INFO stats
```

**Backend use case.** Favor recently viewed product pages in a bounded cache.

**Common mistake.** Expecting exact deterministic eviction order.

**Trade-off.** Recency adapts to changing demand and can be sensitive to one-time traffic.

**Follow-up.** When would LFU handle a workload better?

## 22. What is Redis LFU?

**30-second answer.** Redis approximates least-frequently-used eviction, with decaying access frequency.

**2-minute explanation.** This favors repeatedly read items and lets formerly popular items decay over time. A burst of one-time page scans may leave the frequently accessed product keys more protected than with a recency-based policy. The memory Compose fixture uses allkeys-lfu so both expiring and persistent values are eligible under pressure.

```sh
npm run example -- memory
```

**Backend use case.** Preserve a small set of consistently popular catalog products.

**Common mistake.** Interpreting access counters as exact lifetime request counts.

**Trade-off.** Frequency tracks persistent popularity but can take time to adapt to demand changes.

**Follow-up.** How does decay affect a rapidly changing working set?

## 23. How would you design cache keys?

**30-second answer.** Encode scope, representation version, resource identity, and normalized request dimensions.

**2-minute explanation.** This API uses a namespace and schema version before the generation and resource. IDs are canonical UUIDs, and validated slugs cannot contain the separator. Give each distinct representation its own identity. For arbitrary filter objects, canonicalize ordering and types before applying a digest. A schema version lets newly deployed readers avoid old incompatible payloads.

```sh
npm test -- -t 'isolates namespace'
```

**Backend use case.** Separate catalog entries for different environments or API response versions.

**Common mistake.** Building keys directly from unvalidated query strings.

**Trade-off.** Explicit keys support inspection, and digests keep arbitrarily complex dimension sets bounded.

**Follow-up.** How would you handle a schema change during a rolling deployment?

## 24. How would you cache paginated API responses?

**30-second answer.** Key each normalized page by all query dimensions and use stable database ordering.

**2-minute explanation.** Here lists include page and limit, and category views also include the normalized slug. PostgreSQL always orders by UUID so identical queries produce stable ordering for a fixed dataset. An insert or deletion can shift many offset pages. Cache pages with demonstrated reuse, keep page sizes bounded, and consider cursor pagination for deep browsing.

```sh
npm run test:integration -- -t 'normalizes categories'
```

**Backend use case.** Cache high-traffic category pages and the catalog landing page.

**Common mistake.** Omitting the sort, filter, or page size from the key.

**Trade-off.** Broad page caching raises memory usage, while restricting to popular pages can improve reuse.

**Follow-up.** How would cursor-based pagination change the key?

## 25. How would you invalidate list caches after updates?

**30-second answer.** Rotate a shared generation or track exact affected keys when dependencies are narrow enough.

**2-minute explanation.** A global pointer makes every list and category page from an old generation unreachable and avoids keyspace scans. Updating a category may alter both category memberships and all catalog pages containing that row. At higher write rates, smaller generations reduce churn, but every mutation must identify each affected dependency and protect concurrent fills.

```sh
npm run test:integration -- -t 'across mutations'
```

**Backend use case.** Refresh both sides of a category move.

**Common mistake.** Wildcard deleting an entire keyspace or overlooking the old category.

**Trade-off.** A shared generation minimizes invalidation work and maximizes cache churn on each write.

**Follow-up.** How would you handle membership moves with category-level generations?

## 26. What happens if Redis goes down?

**30-second answer.** Catalog reads fall back to PostgreSQL within the app's Redis operation budget.

**2-minute explanation.** Disabled offline queuing avoids waiting for reconnect before deciding to fall back. The app bounds waits for a Redis reply, tracks errors, and exposes degraded health if PostgreSQL remains available. Background reconnect restores cache usage. Database capacity is still a dependency, and a fault after a write commits can delay cache freshness.

```sh
npm run example -- E
```

**Backend use case.** Serve product detail during a Redis network interruption.

**Common mistake.** Assuming fallback can absorb unlimited traffic.

**Trade-off.** Availability improves if PostgreSQL has headroom, but fallback can raise load quickly.

**Follow-up.** How would you add overload protection during a prolonged outage?

## 27. How do you prevent stale cache data?

**30-second answer.** Combine database-first mutations, generation-scoped fills, bounded expiry, and a documented failure policy.

**2-minute explanation.** Rotation handles late fills when Redis is healthy. Expiry bounds stale data after a failed rotation, and a durable outbox could coordinate retries after process failure. Define strong consistency at the operation boundary. Browsing can tolerate stale values within limits, while accepting a stock-dependent order should use transactional SQL.

```sh
npm run example -- race
```

**Backend use case.** Read fresh stock after an acknowledged catalog invalidation.

**Common mistake.** Extending a stale entry forever with sliding TTL.

**Trade-off.** Strict freshness costs additional source checks or cross-system coordination.

**Follow-up.** When would you route reads directly to PostgreSQL?

## 28. How would you measure caching performance?

**30-second answer.** Compare query counts and latency distributions for cold, warm, concurrent, expiry, and outage scenarios.

**2-minute explanation.** Record request count, hit rate, database query attempts, Redis errors, fallback count, median and p95 latency. Warm connections before measuring and specify which runs include artificial delay. Inspect distributions across repeated iterations. A local index lookup can be faster than two local Redis calls plus parsing, so measure database pressure as well as latency.

```sh
npm run benchmark
```

**Backend use case.** Evaluate whether a cache is reducing connection-pool work.

**Common mistake.** Comparing a cold database connection with a warmed cache and generalizing the result.

**Trade-off.** Controlled workloads are repeatable but represent only the traffic and topology tested.

**Follow-up.** How would you compare production performance without a disruptive experiment?

## 29. What are the disadvantages of caching?

**30-second answer.** Caching adds stale-data windows, another dependency, operational overhead, and new load patterns.

**2-minute explanation.** A database-only baseline can be simpler and especially competitive for small indexed queries. Memory limits, closely timed expirations, and outage fallback can all increase database traffic. Redis reads cost network and serialization time. Workloads with low reuse, frequent writes, or strict freshness requirements may benefit more from database tuning.

```sh
npm run benchmark
```

**Backend use case.** Decide whether to cache a high-cardinality, low-reuse query.

**Common mistake.** Measuring hit rate alone and ignoring cache memory, latency, and recomputation.

**Trade-off.** Savings depend on reuse and the relative costs of Redis and SQL.

**Follow-up.** What evidence would lead you to remove a cache?

## 30. How would you design Redis caching for a multi-tenant SaaS application?

**30-second answer.** Authorize first and derive scope from verified tenant and user identity before constructing a cache key.

**2-minute explanation.** Include tenant and user or permission scope when output varies with access. Give tenants separate invalidation generations where practical. For private views, key on all row filters, policy revisions, and representation dimensions. Apply limits against a tenant consuming the shared cache, and keep private data out of public keys and operational logs.

```redis
SET tenant-acme:v1:role-reader:policy-12:catalog:page:1 '[]' EX 60
GET tenant-acme:v1:role-reader:policy-12:catalog:page:1
```

**Backend use case.** Cache tenant-filtered catalog data for authorized readers.

**Common mistake.** Trusting a tenant ID in an unverified HTTP header or sharing keys across different row permissions.

**Trade-off.** Finer-grained isolation protects data and reduces sharing opportunities.

**Follow-up.** How do permission changes invalidate previously cached results?
