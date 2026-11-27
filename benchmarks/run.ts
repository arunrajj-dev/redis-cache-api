import { mkdir, writeFile } from 'node:fs/promises';
import { cpus, platform, release, totalmem } from 'node:os';
import { z } from 'zod';
import { seedId } from '../database/setup.js';
import { keys } from '../src/cache/keys.js';
import { fixtures, json, waitFor } from './fixture.js';

const options = z
  .object({
    BENCHMARK_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(20),
    BENCHMARK_ITERATIONS: z.coerce.number().int().min(2).max(20).default(3),
  })
  .parse(process.env);
const concurrency = options.BENCHMARK_CONCURRENCY;
const iterations = options.BENCHMARK_ITERATIONS;
const id = seedId(1);
const detail = '/api/products/' + id;
const slow = '/api/demo/slow-query?id=' + id;
const cases = [
  'database-only',
  'cold-cache',
  'warm-cache',
  'after-expiration',
  'concurrent-no-dedup',
  'concurrent-single-flight',
  'redis-outage',
  'after-update',
] as const;

const environment = await fixtures();
try {
  const version = await environment.pool.query<{ server_version: string }>(
    'SHOW server_version',
  );
  const dataset = await environment.pool.query<{ count: number }>(
    'SELECT count(*)::int FROM products',
  );
  const rows = [];
  let serverInfo = '';
  let simulatedDelayMs = 0;
  for (const scenario of cases) {
    for (let iteration = 1; iteration <= iterations; iteration++) {
      const concurrentMiss = scenario.startsWith('concurrent-');
      const instance = await environment.start({
        enabled: scenario !== 'database-only',
        deduplicate: scenario !== 'concurrent-no-dedup',
        ttl: scenario === 'after-expiration' ? 1 : 300,
      });
      try {
        if (!serverInfo)
          serverInfo =
            (await instance.redis.info('server'))
              .match(/^redis_version:(.+)$/m)?.[1]
              ?.trim() ?? 'unknown';
        simulatedDelayMs = instance.config.DEMO_DELAY_MS;
        const path = concurrentMiss ? slow : detail;
        // Warm the HTTP stack, database connection and client before the measured scenarios.
        await instance.request(detail);
        if (scenario === 'cold-cache') await instance.cache.invalidate();
        if (scenario === 'after-expiration') {
          const namespace = instance.config.CACHE_NAMESPACE;
          const generation = await instance.redis.get(
            keys.generation(namespace),
          );
          if (!generation) throw new Error('Missing expiration fixture');
          await waitFor(
            async () =>
              (await instance.redis.exists(
                keys.entry(namespace, generation, keys.product(id)),
              )) === 0,
          );
        }
        if (scenario === 'redis-outage') instance.redis.destroy();
        const before = instance.metrics.snapshot();
        let stock: number | undefined;
        if (scenario === 'after-update') {
          stock = iteration;
          await instance.request(detail, 200, json('PATCH', { stock }));
        }
        const count =
          concurrentMiss ||
          ['database-only', 'warm-cache', 'redis-outage'].includes(scenario)
            ? concurrency
            : 1;
        const latencies = (
          await Promise.all(
            Array.from({ length: count }, async () => {
              const started = performance.now();
              const product = await instance.request(path);
              if (stock !== undefined && product.stock !== stock)
                throw new Error('Observed stale stock after update');
              return performance.now() - started;
            }),
          )
        ).sort((a, b) => a - b);
        const after = instance.metrics.snapshot();
        const hits = after.hits - before.hits;
        const misses = after.misses - before.misses;
        const middle = Math.floor(count / 2);
        rows.push({
          scenario,
          iteration,
          requests: count,
          hits,
          misses,
          hitRate: hits + misses ? hits / (hits + misses) : 0,
          dbQueries: after.dbQueries - before.dbQueries,
          averageMs: latencies.reduce((sum, value) => sum + value, 0) / count,
          medianMs:
            count % 2
              ? latencies[middle]!
              : (latencies[middle - 1]! + latencies[middle]!) / 2,
          p95Ms: latencies[Math.ceil(count * 0.95) - 1]!,
          redisErrors: after.redisErrors - before.redisErrors,
          fallbacks: after.fallbacks - before.fallbacks,
          invalidations: after.invalidations - before.invalidations,
        });
      } finally {
        await instance.close();
      }
    }
  }
  const metadata = {
    timestamp: new Date().toISOString(),
    node: process.version,
    platform: platform(),
    osRelease: release(),
    cpu: cpus()[0]?.model,
    logicalCpus: cpus().length,
    memoryBytes: totalmem(),
    redis: serverInfo,
    postgres: version.rows[0]?.server_version,
    datasetSize: dataset.rows[0]?.count,
    iterations,
    concurrency,
    simulatedDelayMs,
    note: 'One loopback HTTP server per iteration. The delay applies only to concurrent cold-miss scenarios. The post-update query counter includes the PATCH.',
  };
  const headers = Object.keys(rows[0]!);
  const csv =
    [
      headers.join(','),
      ...rows.map((row) => Object.values(row).join(',')),
    ].join('\n') + '\n';
  const directory = new URL('./results/', import.meta.url);
  await mkdir(directory, { recursive: true });
  await Promise.all([
    writeFile(
      new URL('benchmark.json', directory),
      JSON.stringify({ metadata, rows }, null, 2) + '\n',
    ),
    writeFile(new URL('benchmark.csv', directory), csv),
  ]);
  console.table(rows);
  console.log('Wrote benchmarks/results/benchmark.json and benchmark.csv');
} finally {
  await environment.close();
}
