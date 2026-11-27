import { z } from 'zod';
import { keys } from '../cache/keys.js';
import type { Cache } from '../cache/service.js';
import type { Config } from '../config.js';
import type { ProductRepository } from './repository.js';
import {
  productSchema,
  type CreateProduct,
  type Page,
  type UpdateProduct,
} from './schema.js';

const productsSchema = z.array(productSchema);
const nullableProduct = productSchema.nullable();

export class ProductService {
  constructor(
    private readonly repository: ProductRepository,
    private readonly cache: Cache,
    private readonly config: Config,
  ) {}

  find(id: string) {
    return this.cache.read(
      keys.product(id),
      nullableProduct,
      this.config.PRODUCT_TTL_SECONDS,
      () => this.repository.find(id),
    );
  }

  list(page: Page, category?: string) {
    return this.cache.read(
      keys.list(page, category),
      productsSchema,
      this.config.LIST_TTL_SECONDS,
      () => this.repository.list(page, category),
    );
  }

  async create(input: CreateProduct) {
    const product = await this.repository.create(input);
    await this.cache.invalidate();
    return product;
  }

  async update(id: string, input: UpdateProduct) {
    const product = await this.repository.update(id, input);
    if (product) await this.cache.invalidate();
    return product;
  }

  async delete(id: string) {
    const deleted = await this.repository.delete(id);
    if (deleted) await this.cache.invalidate();
    return deleted;
  }
}
