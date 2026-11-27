import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  fixtures,
  connect,
  json,
  silent,
  waitFor,
} from '../benchmarks/fixture.js';
import { seedId } from '../database/setup.js';
import { redisClient } from '../src/cache/client.js';
import { keys } from '../src/cache/keys.js';
import { configSchema, readConfig } from '../src/config.js';

const mode = process.argv[2];
const id = seedId(1);
const path = '/api/products/' + id;

async function fundamentals() {
  const redis = redisClient(readConfig(), silent);
  const prefix = 'basics-' + randomUUID();
  const [string, counter, hash, list, set, sorted] = [
    'string',
    'counter',
    'hash',
    'list',
    'set',
    'sorted',
  ].map((type) => prefix + ':' + type) as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  await connect(redis);
  try {
    await redis.set(string, 'Redis');
    assert.equal(await redis.get(string), 'Redis');
    assert.equal(await redis.exists(string), 1);
    await redis.expire(string, 30);
    const ttl = await redis.ttl(string);
    const increments = await Promise.all(
      Array.from({ length: 10 }, () => redis.incr(counter)),
    );
    assert.equal(new Set(increments).size, 10);
    await redis.hSet(hash, { name: 'Book', stock: '7' });
    await redis.rPush(list, ['first', 'second']);
    await redis.sAdd(set, ['books', 'books', 'home']);
    await redis.zAdd(sorted, [
      { score: 4, value: 'books' },
      { score: 10, value: 'home' },
    ]);
    console.log({
      ttl,
      values: await redis.mGet([string, counter]),
      hash: await redis.hGetAll(hash),
      list: await redis.lRange(list, 0, -1),
      set: await redis.sMembers(set),
      sorted: await redis.zRangeWithScores(sorted, 0, -1),
      deleted: await redis.del(string),
    });
  } finally {
    try {
      await redis.unlink([string, counter, hash, list, set, sorted]);
    } finally {
      redis.destroy();
    }
  }
}

async function memory() {
  const port = process.env.EVICTION_PORT ?? '6380';
  const redis = redisClient(
    configSchema.parse({ REDIS_URL: 'redis://127.0.0.1:' + port }),
    silent,
  );
  const prefix = 'memory-' + randomUUID();
  await connect(redis);
  const metric = (report: string, name: string) =>
    Number(report.match(new RegExp('^' + name + ':(\\d+)', 'm'))?.[1]);
  try {
    const settings = await redis.configGet(['maxmemory', 'maxmemory-policy']);
    const policy = settings['maxmemory-policy'] ?? '';
    const capacity = Number(settings.maxmemory);
    if (
      !['allkeys-lru', 'allkeys-lfu', 'volatile-lru', 'volatile-lfu'].includes(
        policy,
      ) ||
      capacity <= 0 ||
      capacity > 8388608
    ) {
      throw new Error(
        'Use the isolated Compose eviction fixture with an 8 MiB or smaller memory cap',
      );
    }
    const before = metric(await redis.info('stats'), 'evicted_keys');
    const sample = JSON.stringify({ description: 'x'.repeat(32_768) });
    const persistent = prefix + ':persistent';
    await redis.set(persistent, sample);
    await redis.set(prefix + ':sample', sample, { EX: 60 });
    const sampleBytes = await redis.memoryUsage(prefix + ':sample');
    for (let index = 0; index < 384; index++) {
      await redis.set(prefix + ':' + index, sample, { EX: 60 });
    }
    const evicted = metric(await redis.info('stats'), 'evicted_keys') - before;
    assert.ok(evicted > 0);
    const persistentSurvived = (await redis.exists(persistent)) === 1;
    if (policy.startsWith('volatile-')) assert.ok(persistentSurvived);
    console.log({
      policy,
      capacity,
      payloadBytes: Buffer.byteLength(sample),
      sampleBytes,
      persistentSurvived,
      evicted,
      usedBytes: metric(await redis.info('memory'), 'used_memory'),
    });
  } finally {
    try {
      for await (const batch of redis.scanIterator({ MATCH: prefix + ':*' })) {
        if (batch.length) await redis.unlink(batch);
      }
    } finally {
      redis.destroy();
    }
  }
}

async function catalog() {
  const scenario = mode?.toUpperCase();
  if (
    !['A', 'B', 'C', 'D', 'E', 'TTL', 'NEGATIVE', 'RACE'].includes(
      scenario ?? '',
    )
  )
    throw new Error(
      'Choose basics, memory, A, B, C, D, E, ttl, negative or race',
    );
  const environment = await fixtures();
  try {
    for (const deduplicate of scenario === 'D' ? [false, true] : [true]) {
      const f = await environment.start({
        deduplicate,
        ttl: scenario === 'TTL' ? 1 : 300,
      });
      try {
        switch (scenario) {
          case 'A':
            assert.deepEqual(await f.request(path), await f.request(path));
            assert.equal(f.metrics.dbQueries, 1);
            break;
          case 'B':
            await f.request(path);
            await f.request(path, 200, json('PATCH', { stock: 25 }));
            assert.equal((await f.request(path)).stock, 25);
            break;
          case 'C': {
            const old = '/api/products/category/electronics';
            const next = '/api/products/category/books';
            await f.request(old);
            await f.request(old);
            await f.request(next);
            await f.request(path, 200, json('PATCH', { category: 'books' }));
            assert.ok(
              !(await f.request(old)).some(
                (product: { id: string }) => product.id === id,
              ),
            );
            assert.equal((await f.request(next))[0].id, id);
            break;
          }
          case 'D':
            await Promise.all(
              Array.from({ length: 20 }, () =>
                f.request('/api/demo/slow-query?id=' + id),
              ),
            );
            break;
          case 'E': {
            const product = await f.request(path);
            f.redis.destroy();
            await f.request('/health');
            assert.deepEqual(await f.request(path), product);
            assert.equal(f.metrics.fallbacks, 1);
            await connect(f.redis);
            assert.deepEqual(await f.request(path), product);
            break;
          }
          case 'TTL': {
            await f.request(path);
            const generation = await f.redis.get(
              keys.generation(f.config.CACHE_NAMESPACE),
            );
            assert.ok(generation);
            const key = keys.entry(
              f.config.CACHE_NAMESPACE,
              generation,
              keys.product(id),
            );
            console.log({ initialTtlMs: await f.redis.pTTL(key) });
            await waitFor(async () => (await f.redis.exists(key)) === 0);
            await f.request(path);
            assert.equal(f.metrics.dbQueries, 2);
            break;
          }
          case 'NEGATIVE': {
            const notFound = '/api/products/' + seedId(1001);
            await f.request(notFound, 404);
            await f.request(notFound, 404);
            assert.equal(f.metrics.negativeHits, 1);
            assert.equal(f.metrics.dbQueries, 1);
            break;
          }
          case 'RACE': {
            const generationKey = keys.generation(f.config.CACHE_NAMESPACE);
            const unsafeKey = f.config.CACHE_NAMESPACE + ':unsafe';
            const initialGeneration = await f.redis.get(generationKey);
            await f.request(path);
            const generation = await f.redis.get(generationKey);
            assert.ok(generation);
            const versioned = keys.entry(
              f.config.CACHE_NAMESPACE,
              generation,
              keys.product(id),
            );
            const old = await f.redis.get(versioned);
            assert.ok(old);
            await f.redis.del([unsafeKey, versioned]);
            const stale = await f.repository.find(id);
            assert.ok(stale);
            await f.request(path, 200, json('PATCH', { stock: 42 }));
            // This models an older reader filling after a committed write and invalidation.
            await f.redis.set(unsafeKey, JSON.stringify(stale), { EX: 30 });
            await f.redis.set(versioned, old, { EX: 30 });
            const unsafe = JSON.parse((await f.redis.get(unsafeKey))!).stock;
            const versionedStock = (await f.request(path)).stock;
            assert.equal(unsafe, stale.stock);
            assert.equal(versionedStock, 42);
            console.log({
              initialGeneration,
              unsafeStock: unsafe,
              versionedStock,
            });
            break;
          }
        }
        console.log({ scenario, deduplicate, ...f.metrics.snapshot() });
      } finally {
        await f.close();
      }
    }
  } finally {
    await environment.close();
  }
}

if (mode === 'basics') await fundamentals();
else if (mode === 'memory') await memory();
else await catalog();
