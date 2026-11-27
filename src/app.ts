import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import express, { type ErrorRequestHandler, type Response } from 'express';
import type { Pool } from 'pg';
import { ZodError } from 'zod';
import type { Redis } from './cache/client.js';
import { keys } from './cache/keys.js';
import { Metrics } from './cache/metrics.js';
import { Cache } from './cache/service.js';
import type { Config } from './config.js';
import { requestContext, type Logger } from './log.js';
import { ProductRepository } from './products/repository.js';
import {
  categorySchema,
  createSchema,
  idSchema,
  pageSchema,
  productSchema,
  updateSchema,
} from './products/schema.js';
import { ProductService } from './products/service.js';

const missing = (res: Response) => res.status(404).json({ error: 'not_found' });

const nullableProduct = productSchema.nullable();

export function createApp({
  config,
  pool,
  redis,
  log,
  deduplicate,
  beforeQuery,
}: {
  config: Config;
  pool: Pool;
  redis: Redis;
  log: Logger;
  deduplicate?: boolean;
  beforeQuery?: () => Promise<void>;
}) {
  const app = express();
  const metrics = new Metrics();
  const cache = new Cache(redis, config, metrics, log, deduplicate);
  const repository = new ProductRepository(pool, () => {
    metrics.dbQueries++;
  });
  const service = new ProductService(repository, cache, config);
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const requestId = randomUUID();
    const started = performance.now();
    res.set('X-Request-Id', requestId).set('Cache-Control', 'no-store');
    res.once('finish', () =>
      log('http_request', {
        requestId,
        method: req.method,
        status: res.statusCode,
        durationMs: performance.now() - started,
      }),
    );
    requestContext.run(requestId, next);
  });
  app.use(express.json({ limit: '16kb' }));

  app.get('/health', async (_req, res) => {
    const [database, redisStatus] = await Promise.all([
      pool.query('SELECT 1').then(
        () => true,
        () => false,
      ),
      cache.healthy(),
    ]);
    res.status(database ? 200 : 503).json({
      status: !database
        ? 'unavailable'
        : redisStatus === false
          ? 'degraded'
          : 'ok',
    });
  });
  app.get('/api/products', async (req, res) => {
    res.json(await service.list(pageSchema.parse(req.query)));
  });
  app.get('/api/products/category/:category', async (req, res) => {
    res.json(
      await service.list(
        pageSchema.parse(req.query),
        categorySchema.parse(req.params.category),
      ),
    );
  });
  app.get('/api/products/:id', async (req, res) => {
    const product = await service.find(idSchema.parse(req.params.id));
    return product ? res.json(product) : missing(res);
  });

  if (config.NODE_ENV !== 'production') {
    app.post('/api/products', async (req, res) => {
      res.status(201).json(await service.create(createSchema.parse(req.body)));
    });
    app.patch('/api/products/:id', async (req, res) => {
      const product = await service.update(
        idSchema.parse(req.params.id),
        updateSchema.parse(req.body),
      );
      return product ? res.json(product) : missing(res);
    });
    app.delete('/api/products/:id', async (req, res) => {
      if (!(await service.delete(idSchema.parse(req.params.id))))
        return missing(res);
      return res.sendStatus(204);
    });
    app.get('/api/cache/stats', (_req, res) => res.json(metrics.snapshot()));
    app.post('/api/cache/invalidate/:id', async (req, res) => {
      idSchema.parse(req.params.id);
      if (!(await cache.invalidate()))
        return res.status(503).json({ error: 'cache_unavailable' });
      return res.sendStatus(204);
    });
    app.get('/api/demo/slow-query', async (req, res) => {
      const id = idSchema.parse(req.query.id);
      const product = await cache.read(
        `demo:${keys.product(id)}`,
        nullableProduct,
        config.PRODUCT_TTL_SECONDS,
        async () => {
          await (beforeQuery?.() ?? setTimeout(config.DEMO_DELAY_MS));
          return repository.find(id);
        },
      );
      return product ? res.json(product) : missing(res);
    });
  }
  app.use((_req, res) => missing(res));
  const errorHandler: ErrorRequestHandler = (
    error: unknown,
    _req,
    res,
    next,
  ) => {
    if (res.headersSent) return next(error);
    if (error instanceof ZodError)
      return res.status(400).json({ error: 'invalid_request' });
    if (typeof error === 'object' && error !== null) {
      if ('type' in error && error.type === 'entity.too.large')
        return res.status(413).json({ error: 'payload_too_large' });
      if ('type' in error && error.type === 'entity.parse.failed')
        return res.status(400).json({ error: 'invalid_request' });
      if ('code' in error && error.code === '23505')
        return res.status(409).json({ error: 'conflict' });
      if (error instanceof URIError)
        return res.status(400).json({ error: 'invalid_request' });
    }
    log('request_failed');
    return res.status(500).json({ error: 'internal_error' });
  };
  app.use(errorHandler);
  return { app, metrics, cache, repository };
}
