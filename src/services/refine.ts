import type { Clause, Query } from '../schemas/query.ts';

/**
 * Keep only reusable search filters, preferences and sorting. Returning undefined for ambiguous
 * or unrelated turns prevents accidental inheritance.
 * Even a search with zero matches can provide useful filters when the shopper asks to raise the
 * budget.
 *
 * @example
 * Input: { intent: "product_search", hard: [], preferences: ["formal"], sort: "relevance",
 *   sortQuote: null, unresolved: [], ... }
 * Output: { hard: [], preferences: ["formal"], sort: "relevance", sortQuote: null }
 *
 * @example
 * Input: previous = { intent: "help", ... }
 * Output: undefined (a policy question cannot supply search filters)
 */
export function searchContext(previous?: Query) {
  if (previous?.intent !== 'product_search' || previous.reference || previous.unresolved.length)
    return;
  const { hard, preferences, sort, sortQuote } = previous;
  if (!hard.length && !preferences.length && sort === 'relevance') return;
  return { hard, preferences, sort, sortQuote };
}

/**
 * Identify the part of a field that an edit replaces. A new upper price bound can then leave the
 * minimum intact.
 * Both lt and lte use the upper slot, so changing "under" to "up to" replaces the old
 * comparison.
 *
 * @example
 * Input: { field: "price", op: "lt", terms: ["1500"], ... }
 * Output: '["price","upper"]' (a serialized string)
 *
 * @example
 * Input: { field: "price", op: "gte", terms: ["700"], ... }
 * Output: '["price","lower"]' (independent of the upper bound)
 */
function slot(c: Clause) {
  const side =
    c.op === 'noneOf'
      ? 'exclude'
      : c.op.startsWith('lt')
        ? 'upper'
        : c.op.startsWith('gt')
          ? 'lower'
          : 'equals';
  return JSON.stringify([c.field, side]);
}

/**
 * Correct a preference-only new shopping goal mistakenly marked as a follow-up. This keeps
 * unrelated filters out of a fresh search.
 * For example, "something for a wedding" can start fresh, while "these for a wedding" points
 * back to the current results.
 *
 * @example
 * Input: message = "something for a wedding", delta = { intent: "product_search", followUp:
 *   true, hard: [], preferences: ["wedding"], unresolved: [], ... }
 * Output: { ...delta, followUp: false }
 *
 * @example
 * Input: message = "something for a wedding like these", delta = { intent: "product_search",
 *   followUp: true, hard: [], preferences: ["wedding"], ... }
 * Output: delta unchanged with followUp = true because "these" refers back
 */
export function checkScope(message: string, delta: Query): Query {
  if (
    !delta.followUp ||
    delta.intent !== 'product_search' ||
    delta.reference ||
    delta.unresolved.length
  )
    return delta;
  const text = message.trim().toLowerCase();
  if (
    !delta.hard.length &&
    delta.preferences.length &&
    !delta.sortQuote &&
    /^(?:(?:i (?:want|need)|show me|find me)\s+)?something (?:suitable )?for\b/.test(text) &&
    !/\b(?:these|those|same|instead|similar|them)\b/.test(text)
  )
    return { ...delta, followUp: false };
  return delta;
}

/**
 * Merge a verified follow-up into a usable previous plan. Replace edited slots, keep other
 * constraints and inherit sort unless the shopper changed it.
 * Exclusions accumulate across turns. A new explicit sort takes precedence over an inherited
 * one.
 *
 * Keep previous clauses whose slots were untouched, append the edits and combine preferences
 * without duplicates. If there is no usable search or no actionable edit, ask what to change.
 *
 * @example
 * Input: delta = { followUp: true, hard: [sizeXL], ... }, previous = { hard: [white, shirt,
 *   sizeS], sort: "price_asc", ... }
 * Output: { ...delta, hard: [white, shirt, sizeXL], sort: "price_asc", ... } (names represent
 *   clauses)
 *
 * @example
 * Input: delta = { intent: "product_search", followUp: true, hard: [sizeXL], unresolved: [],
 *   reference: null, ... }, previous = undefined
 * Output: { ...delta, unresolved: ["which search or filter to change"] }
 */
export function refine(delta: Query, previous?: Query): Query {
  if (
    !delta.followUp ||
    delta.intent !== 'product_search' ||
    delta.unresolved.length ||
    delta.reference
  )
    return delta;
  const base = searchContext(previous);
  // A self-contained category request needs no prior search.
  if (!previous && delta.hard.some((c) => c.field === 'category' && c.op === 'anyOf'))
    return { ...delta, followUp: false };
  if (!base || (!delta.hard.length && !delta.preferences.length && !delta.sortQuote))
    return { ...delta, unresolved: ['which search or filter to change'] };
  const edits = new Set(delta.hard.filter((c) => c.op !== 'noneOf').map(slot));
  const hard = [...base.hard.filter((c) => !edits.has(slot(c))), ...delta.hard];
  return {
    ...delta,
    hard,
    signals: [...(previous?.signals ?? []), ...(delta.signals ?? [])],
    preferences: [...new Set([...base.preferences, ...delta.preferences])],
    sort: delta.sortQuote ? delta.sort : base.sort,
    sortQuote: delta.sortQuote ?? base.sortQuote,
  };
}
