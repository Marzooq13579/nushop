import { z } from 'zod';
const text = z.string().trim().min(1);
const fields = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]));
export const catalogSchema = z.array(
  z.object({
    product_id: text,
    title: text,
    brand: text.nullish(),
    category_path: z.array(text.nullable()),
    attributes: fields.default({}),
    description: z.string().default(''),
    option_types: z
      .array(
        z.object({
          name: text,
          unit: text.nullish(),
          kind: text.optional(),
          values: z.array(z.union([z.string(), z.number(), z.boolean()])).optional(),
        }),
      )
      .default([]),
    variants: z
      .array(
        z.object({
          sku: text,
          mrp: z.number().nullish(),
          options: fields.default({}),
          price: z.number().nonnegative(),
          stock: z.number().int().nonnegative(),
        }),
      )
      .min(1),
  }),
);
export type Product = z.infer<typeof catalogSchema>[number];
