import type { Page } from '../products/schema.js';

export const keys = {
  generation: (namespace: string) => `${namespace}:v1:generation`,
  entry: (namespace: string, generation: string, resource: string) =>
    `${namespace}:v1:${generation}:${resource}`,
  product: (id: string) => `product:${id}`,
  list: ({ page, limit }: Page, category?: string) =>
    `${category === undefined ? 'list' : `category:${category}`}:page:${page}:limit:${limit}`,
};
