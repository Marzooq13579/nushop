import type { Clause, Query } from '../schemas/query.ts';

// Only pass search context. Never forward chat history, product copy or policy text.
export function searchContext(previous?: Query) {
  if (previous?.intent !== 'product_search' || previous.reference || previous.unresolved.length)
    return;
  const { hard, preferences, sort, sortQuote } = previous;
  if (!hard.length && !preferences.length && sort === 'relevance') return;
  return { hard, preferences, sort, sortQuote };
}

// Commands are typed edits, never inferred from the shopper's phrasing.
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

// Browser context describes a search, never a selected product. Resolve only
// unambiguous scope conflicts before inheriting anything from that search.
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
