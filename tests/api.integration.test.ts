import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import request from 'supertest';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { disposableDatabase } from '../database/disposable.js';
import { seedId } from '../database/setup.js';
import { createApp } from '../src/app.js';
import { redisClient } from '../src/cache/client.js';
import { keys } from '../src/cache/keys.js';
import { configSchema, readConfig } from '../src/config.js';

const base = readConfig();
const id = seedId(1);
const missing = seedId(1001);
const url = (productId = id) => '/api/products/' + productId;
const payload = {
  name: 'Synthetic test item',
  description: 'Test data',
  price: 1999,
  stock: 8,
  category: 'home',
};
const silent = () => {};
const deferred = () => Promise.withResolvers<void>();

let database: Awaited<ReturnType<typeof disposableDatabase>>;
let redis: ReturnType<typeof redisClient>;
let namespace: string;

function start(
  overrides: Record<string, string> = {},
  options: {
    deduplicate?: boolean;
    beforeQuery?: () => Promise<void>;
    pool?: Pool;
  } = {},
) {
  const config = configSchema.parse({
    ...process.env,
    DATABASE_URL: base.DATABASE_URL,
    REDIS_URL: base.REDIS_URL,
    NODE_ENV: 'test',
    CACHE_NAMESPACE: namespace,
    CACHE_ENABLED: 'true',
    PRODUCT_TTL_SECONDS: '2',
    LIST_TTL_SECONDS: '30',
    NEGATIVE_TTL_SECONDS: '1',
    TTL_JITTER: '0',
    SLIDING_TTL: 'false',
    REDIS_TIMEOUT_MS: '250',
    ...overrides,
  });
  const fixture = createApp({
    config,
    pool: database.pool,
    redis,
    log: silent,
    ...options,
  });
  return { ...fixture, http: request(fixture.app) };
}

async function entry(resource = keys.product(id)) {
  const generation = await redis.get(keys.generation(namespace));
  if (!generation) throw new Error('Missing test generation');
  return keys.entry(namespace, generation, resource);
}

beforeAll(async () => {
  database = await disposableDatabase(
    process.env.TEST_DATABASE_URL ??
      'postgres://catalog:catalog@127.0.0.1:25432/catalog',
  );
  redis = redisClient(base, silent);
  const timeout = setTimeout(() => {
    if (redis.isOpen) redis.destroy();
  }, 3000);
  try {
    await redis.connect();
  } finally {
    clearTimeout(timeout);
  }
}, 15000);

beforeEach(() => {
  namespace = 'test-' + randomUUID();
});
afterEach(async () => {
  vi.restoreAllMocks();
  if (!redis?.isReady) return;
  for await (const batch of redis.scanIterator({ MATCH: namespace + ':*' })) {
    if (batch.length) await redis.unlink(batch);
  }
});
afterAll(async () => {
  if (redis?.isOpen) redis.destroy();
  await database?.close();
}, 15000);

describe('product catalog and Redis', () => {
  it('loads PostgreSQL once and returns an equivalent response on hit', async () => {
    const { http, metrics } = start();
    const first = await http.get(url()).expect(200);
    expect(first.body).toMatchObject({
      id,
      name: 'Product 1',
      price: 1017,
      category: 'electronics',
    });
    expect(first.headers['x-request-id']).toMatch(/^[a-f0-9-]+$/);
    expect(first.headers['cache-control']).toBe('no-store');
    await http.get(url()).expect(200, first.body);
    expect(metrics.snapshot()).toMatchObject({
      hits: 1,
      misses: 1,
      dbQueries: 1,
      hitRate: 0.5,
    });
    await http
      .get('/api/cache/stats')
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject(metrics.snapshot());
        expect(body.redisAverageMs).toBeGreaterThan(0);
      });
  });

  it('uses configured detail and list TTLs and reloads an expired entry', async () => {
    const { http, metrics } = start({ PRODUCT_TTL_SECONDS: '1' });
    await http.get(url()).expect(200);
    const key = await entry();
    expect(await redis.pTTL(key)).toBeGreaterThan(0);
    expect(await redis.pTTL(key)).toBeLessThanOrEqual(1000);
    await http.get('/api/products').expect(200);
    const list = await entry(keys.list({ page: 1, limit: 20 }));
    expect(await redis.pTTL(list)).toBeGreaterThan(25000);
    await vi.waitFor(async () => expect(await redis.exists(key)).toBe(0), {
      timeout: 3000,
      interval: 25,
    });
    await http.get(url()).expect(200);
    expect(metrics.snapshot()).toMatchObject({ misses: 3, dbQueries: 3 });
  });

  it('refreshes a sliding entry within a hard deadline', async () => {
    const { http, metrics } = start({
      SLIDING_TTL: 'true',
      PRODUCT_TTL_SECONDS: '10',
    });
    await http.get(url()).expect(200);
    const key = await entry();
    const raw = await redis.get(key);
    const hardExpiry = JSON.parse(raw!).hardExpiry;
    await redis.pExpire(key, 3000);
    await http.get(url()).expect(200);
    expect(await redis.pTTL(key)).toBeGreaterThan(8000);
    expect(await redis.get(key)).toBe(raw);
    expect(await redis.pExpireTime(key)).toBeLessThanOrEqual(hardExpiry);
    expect(metrics.dbQueries).toBe(1);
  });

  it('normalizes categories and pagination and rejects ambiguous inputs', async () => {
    const { http, metrics } = start();
    const first = await http
      .get('/api/products/category/%20Books%20?page=001&limit=002')
      .expect(200);
    expect(first.body).toHaveLength(2);
    expect(
      first.body.every((item: typeof payload) => item.category === 'books'),
    ).toBe(true);
    await http
      .get('/api/products/category/books?limit=2')
      .expect(200, first.body);
    await http.get('/api/products?limit=1&limit=2').expect(400);
    await http.get('/api/products?page=0').expect(400);
    await http.get('/api/products/category/a%3Ab').expect(400);
    await http.get(url('not-a-uuid')).expect(400);
    await http.patch(url()).send({ price: 1.25 }).expect(400);
    await http
      .post('/api/products')
      .set('Content-Type', 'application/json')
      .send('{bad')
      .expect(400);
    expect(metrics.dbQueries).toBe(1);
  });

  it('invalidates negative, detail, category and list entries across mutations', async () => {
    const { http, metrics } = start({ NEGATIVE_TTL_SECONDS: '10' });
    const productId = '00000000-0000-4000-8000-000000000000';
    await http.get(url(productId)).expect(404);
    await http.get(url(productId)).expect(404);
    expect(metrics.snapshot()).toMatchObject({ negativeHits: 1, dbQueries: 1 });
    expect(
      await redis.pTTL(await entry(keys.product(productId))),
    ).toBeLessThanOrEqual(10000);
    const listUrl = '/api/products?limit=1';
    const home = '/api/products/category/home?limit=1';
    const books = '/api/products/category/books?limit=1';
    await http.get(listUrl).expect(200);
    await http.get(home).expect(200);
    const created = await http
      .post('/api/products')
      .send({ ...payload, id: productId })
      .expect(201);
    await http
      .post('/api/products')
      .send({ ...payload, id: productId })
      .expect(409);
    await http.get(url(productId)).expect(200, created.body);
    expect((await http.get(listUrl).expect(200)).body[0].id).toBe(productId);
    expect((await http.get(home).expect(200)).body[0].id).toBe(productId);
    await http.get(books).expect(200);
    const updated = await http
      .patch(url(productId))
      .send({ category: 'books', stock: 12 })
      .expect(200);
    await http.get(url(productId)).expect(200, updated.body);
    expect((await http.get(listUrl).expect(200)).body[0].stock).toBe(12);
    expect((await http.get(home).expect(200)).body[0].id).not.toBe(productId);
    expect((await http.get(books).expect(200)).body[0].id).toBe(productId);
    await http.delete(url(productId)).expect(204);
    await http.get(url(productId)).expect(404);
    expect((await http.get(books).expect(200)).body[0].id).not.toBe(productId);
    expect((await http.get(listUrl).expect(200)).body[0].id).not.toBe(
      productId,
    );
    await http.post('/api/cache/invalidate/' + id).expect(204);
    expect(metrics.invalidations).toBe(4);
  });

  it('repairs malformed JSON and invalid cached payloads', async () => {
    const { http, metrics } = start();
    const expected = (await http.get(url()).expect(200)).body;
    const key = await entry();
    for (const value of [
      '{bad',
      JSON.stringify({
        value: { secret: 'simulated' },
        hardExpiry: Date.now() + 10000,
      }),
    ]) {
      await redis.set(key, value);
      await http.get(url()).expect(200, expected);
    }
    expect(metrics.snapshot()).toMatchObject({
      invalidEntries: 2,
      dbQueries: 3,
      misses: 3,
    });
  });

  it('uses one query for a 20-request stampede and 20 queries without deduplication', async () => {
    for (const deduplicate of [false, true]) {
      const gate = deferred();
      const { http, metrics, cache } = start(
        {},
        { deduplicate, beforeQuery: () => gate.promise },
      );
      await cache.invalidate();
      const requests = Promise.all(
        Array.from({ length: 20 }, () =>
          http.get('/api/demo/slow-query?id=' + id).expect(200),
        ),
      );
      try {
        await vi.waitFor(() => expect(metrics.misses).toBe(20), {
          timeout: 3000,
          interval: 10,
        });
      } finally {
        gate.resolve();
        await requests;
      }
      expect(metrics.dbQueries).toBe(deduplicate ? 1 : 20);
    }
  });

  it('isolates a paused stale read from the next generation and handles concurrent updates', async () => {
    const { http, repository } = start();
    const freshId = randomUUID();
    await http
      .post('/api/products')
      .send({ ...payload, id: freshId })
      .expect(201);
    const read = deferred();
    const resume = deferred();
    const original = repository.find.bind(repository);
    vi.spyOn(repository, 'find').mockImplementationOnce(async (target) => {
      const stale = await original(target);
      read.resolve();
      await resume.promise;
      return stale;
    });
    const overlapping = http
      .get(url(freshId))
      .expect(200)
      .then((response) => response.body);
    try {
      await Promise.race([
        read.promise,
        overlapping.then(() => {
          throw new Error('Read was not paused');
        }),
      ]);
      const [stock, category] = await Promise.all([
        http.patch(url(freshId)).send({ stock: 27 }).expect(200),
        http.patch(url(freshId)).send({ category: 'books' }).expect(200),
      ]);
      expect(stock.body.stock).toBe(27);
      expect(category.body.category).toBe('books');
    } finally {
      resume.resolve();
      expect(await overlapping).toMatchObject({ stock: 8, category: 'home' });
    }
    await http
      .get(url(freshId))
      .expect(200)
      .expect(({ body }) =>
        expect(body).toMatchObject({ stock: 27, category: 'books' }),
      );
    await http.delete(url(freshId)).expect(204);
  });

  it('falls back on a dropped connection and resumes caching after reconnect and key loss', async () => {
    const { http, metrics } = start();
    const expected = (await http.get(url()).expect(200)).body;
    await redis.unlink(await entry());
    const ended = once(redis, 'end');
    redis.destroy();
    await ended;
    try {
      await http.get('/health').expect(200, { status: 'degraded' });
      await http.get(url()).expect(200, expected);
      await http.post('/api/cache/invalidate/' + id).expect(503);
      expect(metrics.snapshot()).toMatchObject({
        fallbacks: 1,
        dbQueries: 2,
        redisErrors: 3,
      });
    } finally {
      await redis.connect();
    }
    await http.get('/health').expect(200, { status: 'ok' });
    await http.get(url()).expect(200, expected);
    await http.get(url()).expect(200, expected);
    expect(metrics.snapshot()).toMatchObject({ hits: 1, dbQueries: 3 });
  });

  it('falls back when Redis rejects a command', async () => {
    const { http, metrics } = start();
    const key = keys.generation(namespace);
    await redis.hSet(key, 'wrong', 'type');
    await http.get(url()).expect(200);
    expect(metrics.snapshot()).toMatchObject({
      redisErrors: 1,
      fallbacks: 1,
      dbQueries: 1,
    });
  });

  it('bounds the wait for a Redis reply after the command is sent', async () => {
    const { http, metrics } = start({ REDIS_TIMEOUT_MS: '40' });
    const control = redisClient(base, silent);
    await control.connect();
    const list = namespace + ':block';
    const blocked = redis.blPop(list, 3);
    try {
      await vi.waitFor(
        async () => {
          expect(await control.sendCommand(['CLIENT', 'LIST'])).toContain(
            'cmd=blpop',
          );
        },
        { timeout: 1000, interval: 10 },
      );
      await http.get(url()).expect(200);
      expect(await control.exists(keys.generation(namespace))).toBe(0);
      expect(metrics.snapshot()).toMatchObject({
        redisErrors: 1,
        fallbacks: 1,
        dbQueries: 1,
      });
    } finally {
      await control.lPush(list, 'release');
      await blocked;
      control.destroy();
    }
  });

  it('propagates database failures without negative caching or sensitive disclosure', async () => {
    const { http, repository, metrics } = start();
    vi.spyOn(repository, 'find').mockImplementationOnce(async () => {
      await database.pool.query('SELECT $1::integer', [
        'postgres://fixture:simulated-secret@localhost/catalog',
      ]);
      return null;
    });
    await http.get(url(missing)).expect(500, { error: 'internal_error' });
    await http.get(url(missing)).expect(404);
    expect(metrics.negativeHits).toBe(0);
    await http.get(url(missing)).expect(404);
    expect(metrics.negativeHits).toBe(1);
  });

  it('hides administration, mutations and demos in production', async () => {
    const { http } = start({ NODE_ENV: 'production' });
    await http.get('/health').expect(200);
    await http.get(url()).expect(200);
    await http.get('/api/cache/stats').expect(404);
    await http.post('/api/cache/invalidate/' + id).expect(404);
    await http.get('/api/demo/slow-query?id=' + id).expect(404);
    await http.post('/api/products').send(payload).expect(404);
    await http.patch(url()).send({ stock: 5 }).expect(404);
    await http.delete(url()).expect(404);
  });
});
