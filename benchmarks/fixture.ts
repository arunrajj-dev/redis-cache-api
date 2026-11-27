import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout } from 'node:timers/promises';
import { disposableDatabase } from '../database/disposable.js';
import { createApp } from '../src/app.js';
import { redisClient } from '../src/cache/client.js';
import { configSchema, readConfig } from '../src/config.js';

export const silent = () => {};

export async function connect(redis: ReturnType<typeof redisClient>) {
  if (redis.isOpen) {
    await waitFor(async () => redis.isReady, 3500);
    return;
  }
  const guard = globalThis.setTimeout(() => {
    if (redis.isOpen) redis.destroy();
  }, 3500);
  try {
    await redis.connect();
  } finally {
    clearTimeout(guard);
  }
}

export async function waitFor(test: () => Promise<boolean>, limitMs = 5000) {
  const deadline = performance.now() + limitMs;
  do {
    if (await test()) return;
    await setTimeout(20);
  } while (performance.now() < deadline);
  throw new Error('Timed out waiting for scenario condition');
}

export async function fixtures() {
  const base = readConfig();
  if (base.NODE_ENV === 'production')
    throw new Error(
      'Run demos and benchmarks against local development services',
    );
  const database = await disposableDatabase(base.DATABASE_URL);
  return {
    pool: database.pool,
    close: database.close,
    async start(
      opts: { enabled?: boolean; deduplicate?: boolean; ttl?: number } = {},
    ) {
      const config = configSchema.parse({
        ...process.env,
        NODE_ENV: 'test',
        CACHE_NAMESPACE: 'demo-' + randomUUID(),
        CACHE_ENABLED: String(opts.enabled ?? true),
        SLIDING_TTL: 'false',
        TTL_JITTER: '0',
        PRODUCT_TTL_SECONDS: String(opts.ttl ?? 300),
      });
      const redis = redisClient(config, silent);
      await connect(redis);
      const app = createApp({
        config,
        pool: database.pool,
        redis,
        log: silent,
        deduplicate: opts.deduplicate,
      });
      const server = app.app.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('Failed to open loopback listener');
      const origin = `http://127.0.0.1:${address.port}`;
      return {
        ...app,
        redis,
        config,
        async request(path: string, expected = 200, options?: RequestInit) {
          const response = await fetch(origin + path, {
            ...options,
            signal: AbortSignal.timeout(10_000),
          });
          const content = await response.text();
          if (response.status !== expected)
            throw new Error(
              `${path} returned ${response.status}, expected ${expected}`,
            );
          return content ? JSON.parse(content) : undefined;
        },
        async close() {
          try {
            await new Promise<void>((resolve, reject) =>
              server.close((error) => (error ? reject(error) : resolve())),
            );
            if (!redis.isReady) await connect(redis);
            for await (const batch of redis.scanIterator({
              MATCH: config.CACHE_NAMESPACE + ':*',
            })) {
              if (batch.length) await redis.unlink(batch);
            }
          } finally {
            if (redis.isOpen) redis.destroy();
          }
        },
      };
    },
  };
}
export const json = (method: string, body: object): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
