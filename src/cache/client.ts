import { createClient } from 'redis';
import type { Config } from '../config.js';
import type { Logger } from '../log.js';

export function redisClient(config: Config, log: Logger) {
  const redis = createClient({
    url: config.REDIS_URL,
    disableOfflineQueue: true,
    commandsQueueMaxLength: 1024,
    socket: {
      connectTimeout: 500,
      reconnectStrategy: (retries) =>
        Math.min(100 * 2 ** Math.min(retries, 5), 3000),
    },
  });
  let reported = false;
  redis.on('error', () => {
    if (!reported) log('redis_connection_error');
    reported = true;
  });
  redis.on('ready', () => {
    if (reported) log('redis_recovered');
    reported = false;
  });
  return redis;
}
export type Redis = ReturnType<typeof redisClient>;
