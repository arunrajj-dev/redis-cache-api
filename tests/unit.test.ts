import { describe, expect, it } from 'vitest';
import { keys } from '../src/cache/keys.js';
import { ttlSeconds } from '../src/cache/service.js';
import { SingleFlight } from '../src/cache/single-flight.js';
import { configSchema } from '../src/config.js';
import {
  categorySchema,
  createSchema,
  pageSchema,
} from '../src/products/schema.js';

describe('configuration and key design', () => {
  it('validates resource TTLs, flags and namespace', () => {
    expect(
      configSchema.parse({
        PRODUCT_TTL_SECONDS: '17',
        NEGATIVE_TTL_SECONDS: '3',
        CACHE_ENABLED: 'false',
      }),
    ).toMatchObject({
      PRODUCT_TTL_SECONDS: 17,
      NEGATIVE_TTL_SECONDS: 3,
      CACHE_ENABLED: false,
    });
    for (const input of [
      { PRODUCT_TTL_SECONDS: '0' },
      { NEGATIVE_TTL_SECONDS: '301' },
      { TTL_JITTER: '0.6' },
      { CACHE_ENABLED: 'yes' },
      { CACHE_NAMESPACE: 'foo:bar' },
    ]) {
      expect(configSchema.safeParse(input).success).toBe(false);
    }
  });
  it('normalizes page, limit and category before key creation', () => {
    expect(
      keys.list(
        pageSchema.parse({ page: '001', limit: '020' }),
        categorySchema.parse(' Books '),
      ),
    ).toBe('category:books:page:1:limit:20');
    expect(keys.list(pageSchema.parse({}), 'books')).toBe(
      'category:books:page:1:limit:20',
    );
  });
  it('isolates namespace, generation, resource, category and pagination', () => {
    const page = { page: 1, limit: 20 };
    const entries = [
      keys.entry('a', 'g', keys.list(page)),
      keys.entry('b', 'g', keys.list(page)),
      keys.entry('a', 'h', keys.list(page)),
      keys.entry('a', 'g', keys.list({ ...page, page: 2 })),
      keys.entry('a', 'g', keys.list({ ...page, limit: 21 })),
      keys.entry('a', 'g', keys.list(page, 'books')),
      keys.entry('a', 'g', keys.list(page, 'home')),
      keys.entry('a', 'g', keys.product('id')),
    ];
    expect(new Set(entries).size).toBe(entries.length);
  });
  it('rejects fractional and out-of-range prices', () => {
    const input = {
      name: 'Book',
      description: '',
      category: 'books',
      stock: 1,
    };
    for (const price of [0.1, -1, Number.MAX_SAFE_INTEGER]) {
      expect(createSchema.safeParse({ ...input, price }).success).toBe(false);
    }
  });
  it('rounds jitter and preserves a minimum TTL', () => {
    expect(ttlSeconds(60, 0)).toBe(60);
    expect(ttlSeconds(60, 0.15, () => 0)).toBe(51);
    expect(ttlSeconds(60, 0.15, () => 1)).toBe(69);
    expect(ttlSeconds(1, 0.5, () => 0)).toBe(1);
  });
});

describe('single-flight', () => {
  it('shares a result for the same key and cleans up after success', async () => {
    const flight = new SingleFlight();
    let calls = 0;
    const loader = async () => ++calls;
    expect(
      await Promise.all([
        flight.run('a', loader),
        flight.run('a', loader),
        flight.run('b', loader),
      ]),
    ).toEqual([1, 1, 2]);
    expect(await flight.run('a', loader)).toBe(3);
  });
  it('propagates the same failure and permits retry', async () => {
    const flight = new SingleFlight();
    const fail = async () => {
      throw new Error('load failed');
    };
    const first = flight.run('a', fail);
    const second = flight.run('a', async () => 0);
    expect(first).toBe(second);
    await expect(second).rejects.toThrow('load failed');
    await expect(flight.run('a', async () => 1)).resolves.toBe(1);
  });
});
