import { z } from 'zod';

export const idSchema = z.uuid().toLowerCase();
const canonicalCategory = z
  .string()
  .max(48)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
export const categorySchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(canonicalCategory);
const nonnegative = z.number().int().min(0).max(2_147_483_647);
const pgText = z
  .string()
  .refine((input) => !input.includes('\0') && input.isWellFormed());
const fields = z.strictObject({
  name: z.string().trim().min(1).max(120).pipe(pgText),
  description: z.string().max(2000).pipe(pgText),
  price: nonnegative,
  category: categorySchema,
  stock: nonnegative,
});
export const createSchema = fields.extend({ id: idSchema.optional() });
export const updateSchema = fields
  .partial()
  .refine((input) => Object.keys(input).length > 0);
export const productSchema = fields.extend({
  id: z.uuid(),
  name: z
    .string()
    .max(240)
    .refine((input) => input.trim().length > 0),
  description: z.string().max(4000),
  category: canonicalCategory,
  updatedAt: z.iso.datetime(),
});
export const pageSchema = z.strictObject({
  page: z
    .string()
    .regex(/^[0-9]{1,6}$/)
    .transform(Number)
    .pipe(z.number().min(1))
    .default(1),
  limit: z
    .string()
    .regex(/^[0-9]{1,3}$/)
    .transform(Number)
    .pipe(z.number().min(1).max(100))
    .default(20),
});
export type Product = z.infer<typeof productSchema>;
export type Page = z.infer<typeof pageSchema>;
export type CreateProduct = z.infer<typeof createSchema>;
export type UpdateProduct = z.infer<typeof updateSchema>;
