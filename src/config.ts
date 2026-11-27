import { z } from 'zod';

const integer = (min: number, max: number, value: number) =>
  z.coerce.number().int().min(min).max(max).default(value);
const flag = (value: boolean) =>
  z
    .enum(['true', 'false'])
    .transform((input) => input === 'true')
    .default(value);
const connection = (protocols: string[]) =>
  z.url().refine((value) => protocols.includes(new URL(value).protocol));

export const configSchema = z
  .object({
    DATABASE_URL: connection(['postgres:', 'postgresql:']).optional(),
    REDIS_URL: connection(['redis:', 'rediss:']).default(
      'redis://127.0.0.1:6379',
    ),
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    PORT: integer(1, 65535, 3000),
    CACHE_NAMESPACE: z
      .string()
      .regex(/^[a-zA-Z0-9-]{1,60}$/)
      .default('catalog'),
    CACHE_ENABLED: flag(true),
    PRODUCT_TTL_SECONDS: integer(1, 86400, 300),
    LIST_TTL_SECONDS: integer(1, 86400, 60),
    NEGATIVE_TTL_SECONDS: integer(1, 300, 10),
    TTL_JITTER: z.coerce.number().min(0).max(0.5).default(0.15),
    SLIDING_TTL: flag(false),
    REDIS_TIMEOUT_MS: integer(10, 2000, 100),
    DEMO_DELAY_MS: integer(0, 5000, 100),
  })
  .refine(
    (env) => env.NODE_ENV !== 'production' || !!env.DATABASE_URL,
    'Set DATABASE_URL for production',
  )
  .transform((env) => ({
    ...env,
    DATABASE_URL:
      env.DATABASE_URL ?? 'postgres://catalog:catalog@127.0.0.1:25432/catalog',
  }));

export type Config = z.infer<typeof configSchema>;
export const readConfig = () => configSchema.parse(process.env);
