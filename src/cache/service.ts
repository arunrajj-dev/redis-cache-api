import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import type { Config } from '../config.js';
import type { Logger } from '../log.js';
import type { Redis } from './client.js';
import { keys } from './keys.js';
import { Metrics } from './metrics.js';
import { SingleFlight } from './single-flight.js';

const envelope = z.strictObject({
  value: z.unknown(),
  hardExpiry: z.number().int().positive(),
});
const generationSchema = z.uuid();
const touch = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('PEXPIREAT', KEYS[1], ARGV[2])
  end
  return 0
`;

export function ttlSeconds(base: number, jitter: number, random = Math.random) {
  return Math.max(1, Math.round(base * (1 + jitter * (2 * random() - 1))));
}

export class Cache {
  private readonly flight = new SingleFlight();
  private lastErrorLog = -Infinity;

  constructor(
    private readonly redis: Redis,
    private readonly config: Config,
    private readonly metrics: Metrics,
    private readonly log: Logger,
    private readonly deduplicate = true,
  ) {}

  private async command<T>(
    operation: string,
    run: (redis: Redis) => Promise<T>,
  ) {
    const started = performance.now();
    this.metrics.redisCommands++;
    let timer: NodeJS.Timeout | undefined;
    try {
      if (!this.redis.isReady) throw new Error('Redis unavailable');
      const controller = new AbortController();
      const deadline = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('Redis command deadline exceeded'));
        }, this.config.REDIS_TIMEOUT_MS);
      });
      return await Promise.race([
        deadline,
        run(this.redis.withAbortSignal(controller.signal)),
      ]);
    } catch {
      this.metrics.redisErrors++;
      if (started - this.lastErrorLog >= 5000) {
        this.lastErrorLog = started;
        this.log('redis_command_failed', { operation });
      }
      return undefined;
    } finally {
      clearTimeout(timer);
      this.metrics.redisTotalMs += performance.now() - started;
    }
  }

  async invalidate() {
    if (!this.config.CACHE_ENABLED) return true;
    const result = await this.command('invalidate', (redis) =>
      redis.set(keys.generation(this.config.CACHE_NAMESPACE), randomUUID()),
    );
    if (result !== 'OK') return false;
    this.metrics.invalidations++;
    return true;
  }

  private async generation() {
    const key = keys.generation(this.config.CACHE_NAMESPACE);
    return this.command('generation', async (redis) => {
      const current = await redis.get(key);
      if (current !== null) return generationSchema.parse(current);
      const candidate = randomUUID();
      if (await redis.set(key, candidate, { NX: true })) return candidate;
      const winner = await redis.get(key);
      return generationSchema.parse(winner);
    });
  }

  async read<T>(
    resource: string,
    schema: z.ZodType<T>,
    ttl: number,
    load: () => Promise<T>,
  ): Promise<T> {
    if (!this.config.CACHE_ENABLED) return load();
    const generation = await this.generation();
    const key =
      generation === undefined
        ? undefined
        : keys.entry(this.config.CACHE_NAMESPACE, generation, resource);
    const raw =
      key === undefined
        ? undefined
        : await this.command('get', (redis) => redis.get(key));
    if (typeof raw === 'string') {
      try {
        const entry = envelope.parse(JSON.parse(raw));
        const value = schema.parse(entry.value);
        if (entry.hardExpiry <= Date.now())
          throw new Error('Entry past hard expiry');
        this.metrics.hits++;
        if (value === null) this.metrics.negativeHits++;
        if (this.config.SLIDING_TTL && value !== null && key) {
          const expiry = Math.min(entry.hardExpiry, Date.now() + ttl * 1000);
          await this.command('touch', (redis) =>
            redis.eval(touch, {
              keys: [key],
              arguments: [raw, String(expiry)],
            }),
          );
        }
        return value;
      } catch {
        this.metrics.invalidEntries++;
      }
    }
    this.metrics.misses++;
    if (raw === undefined) this.metrics.fallbacks++;

    const loadAndFill = async () => {
      const started = Date.now();
      const value = await load();
      if (key !== undefined && raw !== undefined) {
        const base = value === null ? this.config.NEGATIVE_TTL_SECONDS : ttl;
        const duration = ttlSeconds(base, this.config.TTL_JITTER) * 1000;
        const hardExpiry =
          started +
          (this.config.SLIDING_TTL && value !== null ? 4 : 1) * duration;
        const expiresAt = started + duration;
        if (expiresAt > Date.now()) {
          await this.command('set', (redis) =>
            redis.set(key, JSON.stringify({ value, hardExpiry }), {
              PXAT: expiresAt,
            }),
          );
        }
      }
      return value;
    };
    // Unknown generations bypass coalescing so reads after a write cannot join a pre-write fallback.
    return this.deduplicate && key !== undefined && raw !== undefined
      ? this.flight.run(key, loadAndFill)
      : loadAndFill();
  }

  async healthy() {
    return this.config.CACHE_ENABLED
      ? (await this.command('ping', (redis) => redis.ping())) === 'PONG'
      : null;
  }
}
