import type { Clause, Query } from '../src/schemas/query.ts';
export function term(
  field: string,
  value: string,
  op: Clause['op'] = 'anyOf',
  quote = value,
  unit: string | null = null,
): Clause {
  return { field, op, quote, terms: [value], unit };
}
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
