import { Pool } from 'pg';
import { redisClient } from './cache/client.js';
import { createApp } from './app.js';
import { readConfig } from './config.js';
import { log } from './log.js';

const config = readConfig();
const redis = redisClient(config, log);
const pool = new Pool({
  connectionString: config.DATABASE_URL,
  connectionTimeoutMillis: 2000,
  statement_timeout: 3000,
});
pool.on('error', () => log('database_pool_error'));
if (config.CACHE_ENABLED)
  void redis.connect().catch(() => log('redis_connect_stopped'));

const { app } = createApp({ config, pool, redis, log });
const server = app.listen(config.PORT, '127.0.0.1', () =>
  log('listening', { port: config.PORT }),
);

function shutdown() {
  server.close(() => {
    if (redis.isOpen) redis.destroy();
    void pool.end();
  });
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
