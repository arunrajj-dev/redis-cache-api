import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { migrate, seed } from './setup.js';

export async function disposableDatabase(url: string) {
  const name = `catalog_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({
    connectionString: url,
    connectionTimeoutMillis: 2000,
  });
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
  } catch (error) {
    await admin.end();
    throw error;
  }
  const connection = new URL(url);
  connection.pathname = '/' + name;
  const pool = new Pool({
    connectionString: connection.toString(),
    connectionTimeoutMillis: 2000,
    statement_timeout: 3000,
  });
  const close = async () => {
    try {
      await pool.end();
      await admin.query(`DROP DATABASE "${name}"`);
    } finally {
      await admin.end();
    }
  };
  try {
    await migrate(pool);
    await seed(pool);
    return { pool, close };
  } catch (error) {
    await close();
    throw error;
  }
}
