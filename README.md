# Redis Cache API

A TypeScript and Express 5 product catalog that demonstrates how Redis reduces repeated PostgreSQL reads. It includes cache-aside, configurable TTLs with jitter, negative caching, generation-based invalidation, single-flight, observable database fallback, and reproducible benchmarks with real services.

```mermaid
flowchart LR
  Client --> Express
  Express --> Catalog
  Catalog --> Redis[(Redis cache)]
  Catalog --> PostgreSQL[(PostgreSQL source of truth)]
```

## Run locally

Use Node.js 24 or 26 LTS, npm, and Docker Compose. The project uses the official Redis client, node-postgres with raw SQL, Zod, Vitest, and Supertest. The services bind to loopback. Compose maps PostgreSQL to host port `25432` and Redis to `6379`.

```sh
npm ci
docker compose up -d --wait postgres redis
npm run db:migrate
npm run db:seed
npm run dev
```

The seed inserts 1,000 deterministic synthetic products. Rerunning it preserves existing IDs. Copy `.env.example` to `.env` if you want to override the defaults. On Windows PowerShell, use `Copy-Item .env.example .env` and invoke npm as `npm.cmd` if script execution is restricted. For the compiled entry point, run `npm run build` followed by `npm start`.

```sh
curl http://127.0.0.1:3000/health
curl http://127.0.0.1:3000/api/products/00000000-0000-4000-8000-000000000001
curl "http://127.0.0.1:3000/api/products/category/electronics?page=1&limit=5"
curl http://127.0.0.1:3000/api/cache/stats
```

## Configuration

| Variable                            | Default                  | Purpose                                                                               |
| ----------------------------------- | ------------------------ | ------------------------------------------------------------------------------------- |
| `DATABASE_URL`                      | Local Compose database   | Required explicitly when `NODE_ENV=production`                                        |
| `TEST_DATABASE_URL`                 | Local Compose database   | Administrative connection for a disposable integration database, requiring `CREATEDB` |
| `REDIS_URL`                         | `redis://127.0.0.1:6379` | Cache connection                                                                      |
| `NODE_ENV`, `PORT`                  | `development`, `3000`    | Route availability and loopback listener port                                         |
| `CACHE_NAMESPACE`, `CACHE_ENABLED`  | `catalog`, `true`        | Cache scope and database-only bypass                                                  |
| `PRODUCT_TTL_SECONDS`               | `300`                    | Detail and slow demo TTL                                                              |
| `LIST_TTL_SECONDS`                  | `60`                     | Catalog and category page TTL                                                         |
| `NEGATIVE_TTL_SECONDS`              | `10`                     | Cached 404 TTL                                                                        |
| `TTL_JITTER`, `SLIDING_TTL`         | `0.15`, `false`          | Symmetric variation and optional bounded refresh                                      |
| `REDIS_TIMEOUT_MS`, `DEMO_DELAY_MS` | `100`, `100`             | Redis operation deadline and simulated loader latency                                 |

Compose credentials are local fixtures. Keep the API bound to loopback, and keep development routes away from reverse proxies and public tunnels. `NODE_ENV=production` only registers product reads and health. Mutation and cache administration routes have no authentication and exist for local practice.

## HTTP endpoints

| Method | Path                               | Behavior                                                      |
| ------ | ---------------------------------- | ------------------------------------------------------------- |
| GET    | `/health`                          | `ok`, `degraded`, or HTTP 503 `unavailable`                   |
| GET    | `/api/products`                    | Paginated catalog                                             |
| GET    | `/api/products/:id`                | Detail by UUID, or HTTP 404                                   |
| GET    | `/api/products/category/:category` | Paginated category by normalized slug                         |
| POST   | `/api/products`                    | Development create, HTTP 201                                  |
| PATCH  | `/api/products/:id`                | Development partial update, HTTP 200 or 404                   |
| DELETE | `/api/products/:id`                | Development delete, HTTP 204 or 404                           |
| GET    | `/api/cache/stats`                 | Development application counters                              |
| POST   | `/api/cache/invalidate/:id`        | Development catalog-wide generation rotation, HTTP 204 or 503 |
| GET    | `/api/demo/slow-query?id=<uuid>`   | Development cache demo with a simulated delay on misses       |

Lists accept `page` and `limit` (defaults 1 and 20, maximum limit 100) and sort by UUID. Creation takes `name`, `description`, `price`, `category`, `stock`, and an optional `id`. A patch accepts one or more mutable fields. JSON `price` is an integer in INR paise, and `updatedAt` is an ISO 8601 UTC timestamp. PostgreSQL `integer` maps exactly to JavaScript number for the allowed range.

## Cache behavior

A product read first resolves `catalog:v1:generation`, then checks `catalog:v1:<generation>:product:<uuid>`. Lists and categories include the normalized page and limit. Hits skip PostgreSQL. On a miss, the API loads the row or list from PostgreSQL, validates cached data on subsequent reads, and uses a short separate TTL for missing products. Concurrent misses share the underlying load within one process.

Product writes commit in PostgreSQL and then rotate the generation. This invalidates detail, list, category and negative entries while isolating old in-flight fills. If Redis fails, ordinary reads fall back within a bounded Redis wait and the app reconnects in the background. A failed invalidation permits stale results until a later rotation or expiry. The strategy trades broad cache churn for simple concurrency behavior and gives each replica its own single-flight map. See [architecture](docs/architecture.md) and [consistency](docs/cache-consistency.md).

## Verification and benchmarks

```sh
npm test
npm run test:integration
npm run typecheck
npm run lint
npm run format:check
npm run benchmark
```

Integration tests use real Redis with isolated namespaces and a disposable PostgreSQL database. The benchmark exports JSON and CSV under `benchmarks/results/`. In the recorded local run, all 60 warm reads hit Redis and used zero SQL queries. Twenty concurrent cold misses made one database query with single-flight and 20 without. Read the [measured results and environment](docs/benchmarking.md) before comparing latency.

Run [scenarios A–E](docs/learning-progress.md) for detail caching, invalidation, category changes, concurrent misses, and outage recovery. Run `npm run example -- basics` for Redis data types and `npm run example -- race` for stale refill. The [system design case study](docs/system-design-case-study.md) compares alternatives, and the [30 interview questions](docs/interview-questions.md) and [revision cheatsheet](docs/revision-cheatsheet.md) cover freshness, eviction, tenancy, and scale.
