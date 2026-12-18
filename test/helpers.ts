import type { Clause, Query } from '../src/schemas/query.ts';
/**
 * Construct a single-value filter for tests. Defaults mirror an equality clause, but callers
 * can supply a comparison and the exact shopper wording.
 *
 * @example
 * Input: term("size", "XL")
 * Output: { field: "size", op: "anyOf", terms: ["XL"], quote: "XL", unit: null }
 *
 * @example
 * Input: term("price", "900", "lt", "under 900")
 * Output: A strict price clause with terms ["900"] and quote "under 900".
 */
export function term(
  field: string,
  value: string,
  op: Clause['op'] = 'anyOf',
  quote = value,
  unit: string | null = null,
): Clause {
  return { field, op, quote, terms: [value], unit };
}
/**
 * Wrap clauses in a product plan with neutral defaults. Fixtures can override only the fields
 * involved in a particular test.
 *
 * @example
 * Input: plan()
 * Output: { intent: "product_search", hard: [], sort: "relevance", ... }
 *
 * @example
 * Input: plan(term("size","L"), term("color","navy"))
 * Output: A plan whose hard array contains size L followed by colour navy.
 */
export function plan(...hard: Clause[]): Query {
  return {
    intent: 'product_search',
    hard,
    preferences: [],
    sort: 'relevance',
    sortQuote: null,
    unresolved: [],
    reference: null,
  };
}

// Example structured provider output; never loaded by the running app.
export const understatedSignals = ['work', 'pattern', 'embellishment'].map((field, i) => ({
  field,
  preference: 'not too flashy',
  prefer: [['plain'], ['solid'], ['none']][i],
  avoid: i === 2 ? ['sequin', 'beaded'] : [],
}));
