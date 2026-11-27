# Benchmarking

Start the Redis and PostgreSQL Compose services. Run `npm run benchmark` from the repository root. The runner creates and drops a disposable database with 1,000 synthetic products, so the PostgreSQL user needs `CREATEDB`. Each scenario iteration uses a fresh Redis namespace and a real loopback HTTP listener. No existing catalog data or keys are overwritten. The runner deletes its own keys on exit.

Set `BENCHMARK_CONCURRENCY` from 1 to 100 (default 20) and `BENCHMARK_ITERATIONS` from 2 to 20 (default 3) through shell variables or `.env`. A warm-up detail request opens connections and exercises the handler before measurements. Cold and expiration cases use one measured request per iteration. Other read-heavy cases issue concurrent batches for the same product. The concurrent cold-miss comparison uses the same configured `DEMO_DELAY_MS` on each side. The outage case disconnects the fixture Redis client to simulate unavailability without disrupting other services. The after-update case checks fresh stock and includes the PATCH in the query and invalidation counters, while timing only the subsequent GET.

`benchmarks/results/benchmark.json` contains environment metadata and per-iteration rows. `benchmarks/results/benchmark.csv` contains equivalent tabular measurements. Average, median, and nearest-rank p95 are in milliseconds. Hit rate uses application hits and misses, and reports zero when caching is disabled. Database query counts include all measured catalog calls. Use p95 ranges across iterations to show run-to-run variation. Single-request cases have identical average, median, and p95 values per iteration. Exports are regenerated on each run.

## Measured run

28 November 2026, 02:21 IST. Windows 10.0.26300, AMD Ryzen 5 4600H, 12 logical CPUs, Node.js 24.13.0, Redis 8.2.11, and PostgreSQL 17.12. Redis and PostgreSQL ran in local Docker Desktop containers. Three iterations used 20 concurrent clients where indicated and 100 ms simulated delay on the two concurrent cold-miss cases.

| Scenario                         | Measured reads | Hits | Misses | SQL queries | Redis errors / fallbacks | Per-iteration p95 range |
| -------------------------------- | -------------: | ---: | -----: | ----------: | -----------------------: | ----------------------: |
| Database only                    |             60 |    0 |      0 |          60 |                    0 / 0 |          34.31–96.56 ms |
| Cold cache                       |              3 |    0 |      3 |           3 |                    0 / 0 |            6.52–8.60 ms |
| Warm cache                       |             60 |   60 |      0 |           0 |                    0 / 0 |          24.98–41.98 ms |
| After expiration                 |              3 |    0 |      3 |           3 |                    0 / 0 |            7.29–7.89 ms |
| Concurrent misses, naive         |             60 |    0 |     60 |          60 |                    0 / 0 |        133.15–145.64 ms |
| Concurrent misses, single-flight |             60 |    0 |     60 |           3 |                    0 / 0 |        126.55–142.40 ms |
| Redis outage                     |             60 |    0 |     60 |          60 |                  60 / 60 |          26.07–30.35 ms |
| After update                     |              3 |    0 |      3 |           6 |                    0 / 0 |            5.90–7.21 ms |

Warm-cache reads avoided all catalog SQL. Single-flight reduced database fan-out from 20 to one per concurrent cold batch even though every request observed a cache miss. The p95 ranges overlap in multiple comparisons. Local round trips, connection-pool expansion during the first concurrent batch, the small indexed dataset, case ordering, Docker Desktop, and artificial demo delay all influence latency. These measurements characterize this run and should not be treated as a production capacity estimate.
