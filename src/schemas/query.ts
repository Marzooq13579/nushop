import { z } from 'zod';
const text = z.string().trim().min(1);

const clause = z.strictObject({
  quote: text,
  catalogCategory: text.nullable().optional(),
  field: text,
  op: z.enum(['anyOf', 'noneOf', 'lt', 'lte', 'gt', 'gte']),
  terms: z.array(text).min(1),
  unit: text.nullable(),
});
export const supportSchema = z.strictObject({
  parts: z.array(
    z.strictObject({
      question: text,
      sources: z.array(z.strictObject({ key: text, quote: text })),
    }),
  ),
});
export type Support = z.infer<typeof supportSchema>;
export const interpretation = z.strictObject({
  followUp: z.boolean().optional(),
  signals: z
    .array(
      z.strictObject({
        preference: text,
        field: text,
        prefer: z.array(text),
        avoid: z.array(text),
      }),
    )
    .optional(),
  intent: z.enum(['product_search', 'help', 'clarification', 'out_of_scope']),
  hard: z.array(clause),
  preferences: z.array(text),
  framing: z.array(text).optional(),
  sort: z.enum(['price_asc', 'price_desc', 'relevance']),
  sortQuote: text.nullable(),
  reference: text.nullable(),
  unresolved: z.array(text),
});
export const query = interpretation.extend({ support: supportSchema.optional() });
export const input = z.strictObject({
  message: text.max(2000),
  previous: query.extend({ message: text.max(2000).optional() }).optional(),
});
export type Query = z.infer<typeof query> & { message?: string };
export type Clause = z.infer<typeof clause>;
export type Extractor = (
  message: string,
  signal?: AbortSignal,
  previous?: Query,
) => Promise<unknown>;
