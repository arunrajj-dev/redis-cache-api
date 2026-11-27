import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { readConfig } from '../src/config.js';

export const seedId = (index: number) =>
  `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;

export async function migrate(pool: Pool) {
  const sql = await readFile(
    new URL('./migrations/001_create_products.sql', import.meta.url),
    'utf8',
  );
  await pool.query(sql);
}

export async function seed(pool: Pool) {
  const result = await pool.query(`
    INSERT INTO products (id, name, description, price_minor, category, stock, created_at, updated_at)
    SELECT ('00000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid,
           'Product ' || i, 'Synthetic catalog item ' || i,
           1000 + i * 17, (ARRAY['electronics', 'books', 'home'])[1 + (i - 1) % 3],
           i % 70, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'
    FROM generate_series(1, 1000) AS series(i)
    ON CONFLICT (id) DO NOTHING
  `);
  return result.rowCount;
}

if (import.meta.main) {
  const action = process.argv[2];
  if (action !== 'migrate' && action !== 'seed') {
    throw new Error('Choose migrate or seed');
  }
  const config = readConfig();
  if (action === 'seed' && config.NODE_ENV === 'production') {
    throw new Error('Seeding is available in development and test');
  }
  const pool = new Pool({
    connectionString: config.DATABASE_URL,
    connectionTimeoutMillis: 2000,
  });
  try {
    if (action === 'migrate') {
      await migrate(pool);
      console.log('Applied product schema');
    } else {
      console.log(`Inserted ${await seed(pool)} synthetic products`);
    }
  } finally {
    await pool.end();
  }
}
