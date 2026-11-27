import { randomUUID } from 'node:crypto';
import type { Pool, QueryResultRow } from 'pg';
import type { CreateProduct, Page, Product, UpdateProduct } from './schema.js';

type Row = Omit<Product, 'updatedAt'> & { updatedAt: Date };
const columns =
  'id, name, description, price_minor AS price, category, stock, updated_at AS "updatedAt"';
const product = (row: Row): Product => ({
  ...row,
  updatedAt: row.updatedAt.toISOString(),
});

export class ProductRepository {
  constructor(
    private readonly pool: Pool,
    private readonly count: () => void,
  ) {}

  private async query<T extends QueryResultRow>(sql: string, args: unknown[]) {
    this.count();
    return this.pool.query<T>(sql, args);
  }

  async find(id: string) {
    const { rows } = await this.query<Row>(
      `SELECT ${columns} FROM products WHERE id = $1`,
      [id],
    );
    return rows[0] ? product(rows[0]) : null;
  }

  async list({ page, limit }: Page, category?: string) {
    const offset = (page - 1) * limit;
    const { rows } = await (category === undefined
      ? this.query<Row>(
          `SELECT ${columns} FROM products ORDER BY id LIMIT $1 OFFSET $2`,
          [limit, offset],
        )
      : this.query<Row>(
          `SELECT ${columns} FROM products WHERE category = $3 ORDER BY id LIMIT $1 OFFSET $2`,
          [limit, offset, category],
        ));
    return rows.map(product);
  }

  async create(input: CreateProduct) {
    const { rows } = await this.query<Row>(
      `INSERT INTO products (id, name, description, price_minor, category, stock)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${columns}`,
      [
        input.id ?? randomUUID(),
        input.name,
        input.description,
        input.price,
        input.category,
        input.stock,
      ],
    );
    return product(rows[0]!);
  }

  async update(id: string, input: UpdateProduct) {
    const { rows } = await this.query<Row>(
      `UPDATE products SET name = COALESCE($2, name), description = COALESCE($3, description),
       price_minor = COALESCE($4, price_minor), category = COALESCE($5, category),
       stock = COALESCE($6, stock), updated_at = clock_timestamp() WHERE id = $1 RETURNING ${columns}`,
      [
        id,
        input.name,
        input.description,
        input.price,
        input.category,
        input.stock,
      ],
    );
    return rows[0] ? product(rows[0]) : null;
  }

  async delete(id: string) {
    return (
      (await this.query('DELETE FROM products WHERE id = $1', [id]))
        .rowCount === 1
    );
  }
}
