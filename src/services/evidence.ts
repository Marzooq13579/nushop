import { catalog, type Catalog } from '../catalog/index.ts';
import { clean, fieldKey, unitKey, category } from '../catalog/normalize.ts';
import type { Clause, Query } from '../schemas/query.ts';

/**
 * Split shopper text into normalized words, amounts and operators so quotes can be checked token
 * by token.
 * Keeping "1,500" together lets the validator compare the full amount with the proposed price.
 *
 * @example
 * Input: "Navy under 1500"
 * Output: ["navy", "under", "1500"]
 *
 * @example
 * Input: "Waist 32, price <= 1,500"
 * Output: ["waist", "32", "price", "<=", "1,500"]
 */
const tokens = (s: string): string[] =>
  clean(s).match(/\d+(?:[.,]\d+)*|[\p{L}\p{M}]+(?:['’][\p{L}]+)*|[<>]=?|[₹$€£≤≥+−-]/gu) ?? [];
const currency = /^(₹|rs|inr|rupees?|rupaye|rupay|rupaiye|रुपये|रुपए)$/;
/**
 * Read a comparison after an amount so the number keeps its intended bound. The end index is
 * exclusive.
 * The stop index points just past the number. An optional currency word can sit between the
 * number and the comparison.
 *
 * @example
 * Input: words = ["1000", "rupaye", "se", "kam"], stop = 1
 * Output: { op: "lt", end: 4 }
 *
 * @example
 * Input: words = ["750", "or", "less"], stop = 1
 * Output: { op: "lte", end: 3 }
 */
function priceSuffixBound(words: string[], stop: number) {
  const start = stop + Number(currency.test(words[stop]));
  const phrase = words.slice(start, start + 3).join(' ');
  const match = phrase.match(
    /^(se kam|se zyada|tak|or less|or more|से कम)(?: (?:mein|में))?(?= |$)/,
  );
  if (!match) return;
  const op =
    match[1] === 'tak' || match[1] === 'or less'
      ? 'lte'
      : match[1] === 'or more'
        ? 'gte'
        : match[1] === 'se zyada'
          ? 'gt'
          : 'lt';
  return { op, end: start + match[0].split(' ').length } as const;
}
const numeric = /^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.\d{1,2})?$/;
const negation = /^(not|no|without|except|exclude|excluding|nothing)$/;
const connectors = new Set(
  'a an the of in for with and or but to at by from is are my only some something ones please show can you me find have do prefer preferably ideally'.split(
    ' ',
  ),
);
const bounds: [Clause['op'], RegExp][] = [
  ['lte', /(?:\b(?:up to(?: and including)?|no more than|at most|max(?:imum)?)|<=|≤)$/],
  ['gte', /(?:\b(?:at least|minimum)|>=|≥)$/],
  ['lt', /(?:\b(?:under|below|less than)|<)$/],
  ['gt', /(?:\b(?:above|over|more than)|>)$/],
];

/**
 * Parse the entire phrase after a known title. Return undefined on extra requirements so the
 * title shortcut cannot drop them.
 * For example, "under 1500 in XL" must go through the full parser so the size is preserved.
 *
 * @example
 * Input: "under 1500"
 * Output: { field: "price", op: "lt", terms: ["1500"], quote: "under 1500", unit: null }
 *
 * @example
 * Input: "under 1500 in XL"
 * Output: undefined (the size still needs interpretation)
 */
export function priceSuffix(text: string): Clause | undefined {
  const match = clean(text).match(/^(.+?)\s*(?:₹|rs\.?|inr)?\s*(\d[\d,.]*)$/u);
  if (
    !match ||
    !numeric.test(match[2]) ||
    !Number.isSafeInteger(Math.trunc(Number(match[2].replaceAll(',', ''))))
  )
    return;
  const bound = bounds.find(([, pattern]) => match[1].match(pattern)?.[0] === match[1]);
  if (bound) return { field: 'price', op: bound[0], terms: [match[2]], quote: text, unit: null };
}

/**
 * Check proposed filters against the original message and flag unsupported or uncovered wording.
 * This prevents silent changes to shopper requirements. Examples show relevant fields only.
 * Each matched phrase marks its tokens as used. Leftover words can reveal a condition the model
 * missed.
 *
 * Track which tokens each clause owns, then check amounts, units and comparison words against
 * the original request. A valid number can still be attached to the wrong measurement.
 *
 * Check preferences and sort instructions separately. Recover a lone missing category only if
 * unambiguous. Remaining unexplained terms go into unresolved for clarification.
 *
 * @example
 * Input: message = "returns", q = { intent: "help", hard: [], preferences: [], sort:
 *   "price_asc", sortQuote: "cheapest", unresolved: [] }
 * Output: { ...q, unresolved: ["conflicting intent"] }
 *
 * @example
 * Input: message = "how do I return it?", q = { intent: "help", hard: [], preferences: [],
 *   sort: "relevance", sortQuote: null, unresolved: [] }
 * Output: { ...q, unresolved: [] }
 */
export function verify(message: string, q: Query, index: Catalog = catalog) {
  const flags = new Set(q.intent === 'out_of_scope' ? [] : q.unresolved);
  /**
   * Record a problem once so repeated checks do not duplicate clarification prompts.
   * The final query exposes these flags in unresolved so search can ask for clarification.
   *
   * @example
   * Input: flag("waist") twice, starting with an empty set
   * Output: Set { "waist" }
   *
   * @example
   * Input: flags = Set { "waist" }, flag("inseam")
   * Output: Set { "waist", "inseam" }
   */
  const flag = (s: string) => flags.add(s);
  if (q.intent !== 'product_search') {
    if (q.hard.length || q.preferences.length || q.sortQuote || q.sort !== 'relevance')
      flag('conflicting intent');
    return { ...q, unresolved: [...flags] };
  }
  const words = tokens(message);
  const used = new Set<number>(),
    owners = new Map<number, Clause>();
  /**
   * Mark a half-open token range as accounted for so later checks know which words remain.
   * The end position is excluded, leaving the next word available for another clause.
   *
   * @example
   * Input: mark(1, 3) with used initially empty
   * Output: undefined; used becomes Set { 1, 2 }
   *
   * @example
   * Input: used = Set { 0, 1 }, mark(1, 4)
   * Output: undefined; used becomes Set { 0, 1, 2, 3 }
   */
  const mark = (a: number, b: number) => {
    for (let i = a; i < b; i++) used.add(i);
  };
  /**
   * Find the first contiguous match within the allowed range. Set free to require unused tokens.
   * A miss returns -1.
   * With free enabled, a second occurrence of the same phrase can still match if the first was
   * already claimed.
   *
   * @example
   * Input: words = ["navy", "shirt"], locate(["shirt"])
   * Output: 1
   *
   * @example
   * Input: words = ["blue", "shirt"], used = Set { 0 }, locate(["blue"], 0, 2, true)
   * Output: -1 (the only occurrence is already claimed)
   */
  const locate = (part: string[], start = 0, end = words.length, free = false) =>
    words.findIndex(
      (_, i) =>
        i >= start &&
        part.length > 0 &&
        i + part.length <= end &&
        part.every((word, j) => words[i + j] === word && (!free || !used.has(i + j))),
    );
  /**
   * Recognize catalog fields and built-ins so field names cannot disappear as filler words.
   * The catalog supplies dynamic names such as fit, while price and stock are recognized even
   * without attribute entries.
   *
   * @example
   * Input: "price"
   * Output: true
   *
   * @example
   * Input: ""
   * Output: false
   */
  const isField = (w: string) =>
    !!w &&
    (index.fields.has(fieldKey(w)) ||
      ['price', 'stock', 'category', 'brand', 'gender'].includes(w));
  /**
   * Protect numbers, negations and other meaningful tokens from being dismissed as
   * conversational framing.
   * For example, treating "without" as filler could turn an exclusion into a request for the
   * very item the shopper rejected.
   *
   * @example
   * Input: "without"
   * Output: true
   *
   * @example
   * Input: w = "this", q.followUp = true, no catalog field or value named "this"
   * Output: false (the follow-up can use "this" as framing)
   */
  const protectedWord = (w: string) =>
    bounds.some(([, pattern]) => pattern.test(w)) ||
    (!q.followUp && /^(this|that|these|those|it|same|instead)$/.test(w)) ||
    isField(w) ||
    !/^[\p{L}\p{M}]+$/u.test(w) ||
    currency.test(w) ||
    negation.test(w) ||
    /^(nahi|nahin|नहीं|mat)$/.test(w) ||
    index.leaves.has(category(w, index.leaves)) ||
    [...index.values.values()].some((v) => v.has(w));
  // Both endpoints sometimes arrive as separate literal quotes. Rejoin only a
  // complete range whose two amounts are present in the same order.
  const prices = q.hard.filter((c) => c.field === 'price');
  if (prices.length === 2 && prices.every((c) => numeric.test(c.quote))) {
    const match = message.match(/\b(?:from\s+)?₹?([\d,.]+)\s+to\s+₹?([\d,.]+)\b/i);
    if (match && prices.every((c, i) => c.quote === match[i + 1]))
      for (const c of prices) c.quote = match[0];
  }
  const ranges = new Map<number, Set<number>>();
  const limits = new Map<
    string,
    { min: number; max: number; openMin: boolean; openMax: boolean }
  >();
  for (const c of q.hard) {
    const f = (c.field = fieldKey(c.field));
    const quote = tokens(c.quote);
    const scale =
      f === 'price' &&
      quote.at(-1) === 'k' &&
      numeric.test(quote.at(-2) ?? '') &&
      /\dk$/i.test(c.quote);
    if (scale && c.terms.length === 1) {
      const raw = quote.at(-2)!;
      const scaled = Number(raw) * 1000;
      if (clean(c.terms[0]) === raw + 'k' || Number(c.terms[0]) === scaled) c.terms = [raw];
    }
    const range =
      f === 'price' &&
      /^(?:between [₹\s]*[\d,.]+ and [₹\s]*[\d,.]+|(?:from )?₹?\s*[\d,.]+\s*(?:to|[-–])\s*₹?\s*[\d,.]+)$/u.test(
        clean(c.quote),
      );
    // Accept an ungrouped numeric term only when its literal quote proves the value.
    if (f === 'price' && c.terms.length === 1 && numeric.test(c.terms[0])) {
      const matches = quote.filter(
        (w) => numeric.test(w) && w.replaceAll(',', '') === c.terms[0].replaceAll(',', ''),
      );
      if (matches.length === 1) c.terms = [matches[0]];
    }
    const pos = quote.length === 1 ? locate(quote, 0, words.length, true) : locate(quote),
      end = pos + quote.length;
    if (pos < 0 || !clean(message).includes(clean(c.quote))) {
      flag(c.quote);
      continue;
    }
    let previous = -1;
    for (const t of c.terms) {
      const parts = tokens(t);
      const at = locate(parts, pos, end, true),
        stop = at + parts.length;
      if (at < 0 || at <= previous || !clean(c.quote).includes(clean(t))) {
        flag(t);
        continue;
      }
      const before = words[at - 1];
      if (isField(before) && fieldKey(before) !== f && !used.has(at - 1) && words[at - 2] !== f)
        flag(t);
      if (previous >= 0 && !words.slice(previous + 1, at).includes('or')) flag(c.quote);
      mark(at, stop);
      for (let i = at; i < stop; i++) owners.set(i, c);
      for (const j of [at - 1, stop]) if (words[j] && fieldKey(words[j]) === f) used.add(j);
      const comparison = !['anyOf', 'noneOf'].includes(c.op);
      const numberField =
        ['price', 'stock'].includes(f) || index.fields.get(f)?.some((b) => b.type === 'number');
      if (comparison || (numberField && /\d/.test(t))) {
        if (!numeric.test(t) || c.terms.length !== 1) {
          flag(t);
          continue;
        }
        const value = Number(t.replaceAll(',', '')) * (scale ? 1000 : 1);
        if (scale) {
          if (stop !== end - 1 || !Number.isSafeInteger(value)) flag(c.quote);
          else {
            used.add(stop);
            c.terms = [String(value)];
          }
        }
        if (!Number.isSafeInteger(Math.trunc(value))) flag(t);
        let left = at;
        if (currency.test(before)) used.add(--left);
        if (currency.test(words[stop])) used.add(stop);
        const money = left !== at || currency.test(words[stop]);
        if ((money && f !== 'price') || (!range && ['-', '+', '−'].includes(words[left - 1])))
          flag(t);
        if (f === 'price' && c.unit && (!money || !currency.test(clean(c.unit).replace(/\.$/, ''))))
          flag(c.unit);
        if (f === 'price' && c.unit && money && currency.test(clean(c.unit).replace(/\.$/, '')))
          c.unit = 'INR';
        const prefix = words.slice(Math.max(0, left - 4), left).join(' ');
        const bound = bounds.find(([, pattern]) => pattern.test(prefix));
        const suffix =
          f === 'price' && !bound && !scale ? priceSuffixBound(words, stop) : undefined;
        if (range) {
          const endpoints = quote.flatMap((w, j) => (numeric.test(w) ? [pos + j] : []));
          if (endpoints.length !== 2) flag(c.quote);
          const seen = ranges.get(pos) ?? new Set<number>();
          seen.add(at);
          ranges.set(pos, seen);
          for (let k = pos; k < end; k++) if (!numeric.test(words[k])) used.add(k);
          c.op = at === endpoints[0] ? 'gte' : 'lte';
        } else if (suffix) {
          c.op = suffix.op;
          mark(stop, suffix.end);
        } else if (bound) {
          const count = prefix.match(bound[1])![0].split(' ').length;
          if (f !== 'price' && !quote.includes(f)) flag(t);
          c.op = bound[0];
          mark(left - count, left);
        } else if (comparison) flag(t);
        const l = limits.get(f) ?? { min: 0, max: Infinity, openMin: false, openMax: false };
        if (['gt', 'gte', 'anyOf'].includes(c.op) && value >= l.min) {
          l.openMin = c.op === 'gt' || (l.openMin && value === l.min);
          l.min = value;
        }
        if (['lt', 'lte', 'anyOf'].includes(c.op) && value <= l.max) {
          l.openMax = c.op === 'lt' || (l.openMax && value === l.max);
          l.max = value;
        }
        if (l.min > l.max || (l.min === l.max && (l.openMin || l.openMax))) flag(c.quote);
        limits.set(f, l);
        if (f !== 'price') {
          const j = stop + Number(words[stop] === '-'),
            unit = words[j];
          const declared =
            unit && index.fields.get(f)?.some((b) => b.unit && unitKey(b.unit) === unitKey(unit));
          if (c.unit && (!unit || unitKey(unit) !== unitKey(c.unit))) flag(c.unit);
          if (declared || c.unit) {
            mark(stop, j + 1);
            c.unit = unit ?? null;
          }
          // Require the model's axis and the shopper's shorthand to agree.
          if (
            pos === at - 1 &&
            ((f === 'waist' && before === 'w') || (f === 'inseam' && before === 'l')) &&
            /^[wl]\d+$/i.test(c.quote)
          )
            used.add(pos);
          if (
            f === 'inseam' &&
            end === stop + 1 &&
            words[stop] === 'length' &&
            q.hard.some((h) => h.field === 'waist')
          )
            used.add(stop);
          const label = tokens(f),
            anchor = locate(label);
          if (
            anchor >= 0 &&
            locate(label, anchor + 1) < 0 &&
            ((anchor >= pos && anchor < end) || words.filter((w) => numeric.test(w)).length === 1)
          ) {
            mark(anchor, anchor + label.length);
            for (let k = Math.min(anchor, at); k < Math.max(anchor, at); k++)
              if (words[k] === 'size' || !protectedWord(words[k])) used.add(k);
          }
        }
      } else {
        const suffixNeg =
          (end === stop + 1 || (end === stop && c.op === 'noneOf')) &&
          /^(nahi|nahin|नहीं|mat)$/.test(words[stop]);
        if (suffixNeg) used.add(stop);
        const neg = suffixNeg || negation.test(before) || (previous >= 0 && c.op === 'noneOf');
        if (neg !== (c.op === 'noneOf')) flag(t);
        if (negation.test(before)) used.add(at - 1);
        if (c.unit) flag(c.unit);
      }
      previous = stop - 1;
    }
  }
  for (const seen of ranges.values()) if (seen.size !== 2) flag('range');
  /**
   * Account for an unused literal preference or conversational phrase. Flag missing or unsafe
   * text instead of masking a filter.
   * Framing means conversational wording. It gets stricter checks because it will not affect
   * filtering or ranking.
   *
   * @example
   * Input: message = "navy shirt", claim("silk")
   * Output: undefined; flags gains "silk"
   *
   * @example
   * Input: message = "preferably black", used empty, claim("black")
   * Output: undefined; used gains index 1 and no flag is added
   */
  function claim(text: string, framing = false) {
    const part = tokens(text),
      i = locate(part, 0, words.length, true);
    if (
      i < 0 ||
      !clean(message).includes(clean(text)) ||
      part.some((w) =>
        framing ? protectedWord(w) : /\d/.test(w) || index.leaves.has(category(w, index.leaves)),
      )
    ) {
      flag(text);
      return;
    }
    if (!framing && words.slice(i + part.length, i + part.length + 2).includes('only')) flag(text);
    mark(i, i + part.length);
  }
  // Recover a verbatim soft preference omitted from the list but present in ranking signals.
  for (const { preference, field } of q.signals ?? []) {
    if (field !== 'price') continue;
    if (
      !q.preferences.includes(preference) &&
      locate(tokens(preference), 0, words.length, true) >= 0 &&
      clean(message).includes(clean(preference))
    )
      q.preferences.push(preference);
  }
  // A verbatim sort or exclusion is already represented and must not score twice.
  q.preferences = q.preferences.filter(
    (p) =>
      !(q.sortQuote && clean(p) === clean(q.sortQuote)) &&
      !q.hard.some((c) => c.op === 'noneOf' && clean(c.quote) === clean(p)),
  );
  for (const p of q.preferences) claim(p);
  if (q.sort !== 'relevance' && !q.sortQuote) flag('sort');
  if (q.sortQuote) {
    if (
      q.sort === 'relevance' ||
      tokens(q.sortQuote).some((w) => negation.test(w)) ||
      (!/^(?:price )?(?:low to high|high to low)$/.test(clean(q.sortQuote)) &&
        tokens(q.sortQuote).some((w) => [...index.values.values()].some((v) => v.has(w))))
    )
      flag('sort');
    else {
      claim(q.sortQuote);
      if (words.at(-1) === 'first' && !protectedWord('first')) used.add(words.length - 1);
    }
  }
  // Discourse fragments can only account for text present in the message.
  const framing = q.framing?.filter(
    (part) =>
      clean(message).includes(clean(part)) && locate(tokens(part), 0, words.length, true) >= 0,
  );
  for (const part of framing ?? []) claim(part, true);
  /**
   * Allow common linking words to remain unclaimed while protecting catalog meanings of
   * ambiguous conversational particles.
   * A word like "chahiye" is usually filler, but a matching catalog value still needs to be
   * accounted for.
   *
   * @example
   * Input: "and"
   * Output: true
   *
   * @example
   * Input: "1500"
   * Output: false (an amount must be accounted for)
   */
  const isConnector = (word: string) =>
    connectors.has(word) ||
    (/^(mujhe|mein|chahiye|मुझे|में|चाहिए)$/u.test(word) && !protectedWord(word));
  // Recover a single unclaimed catalog noun. Never guess between categories
  // or reinterpret an omitted negation, alternative, brand or attribute.
  if (!q.hard.some((c) => c.field === 'category') && !flags.size) {
    const rest = words.flatMap((w, i) => (!used.has(i) && !isConnector(w) ? [i] : []));
    const term = rest.map((i) => words[i]).join(' ');
    if (
      rest.length &&
      rest.at(-1)! - rest[0] + 1 === rest.length &&
      index.leaves.has(category(term, index.leaves)) &&
      ![...index.values.values()].some((values) => values.has(term)) &&
      !negation.test(words[rest[0] - 1]) &&
      clean(message).includes(term)
    ) {
      q.hard.push({ field: 'category', op: 'anyOf', quote: term, terms: [term], unit: null });
      mark(rest[0], rest.at(-1)! + 1);
    }
  }
  for (const [i, w] of words.entries()) {
    if (
      w === 'or' &&
      !used.has(i) &&
      (!owners.has(i - 1) || owners.get(i - 1) !== owners.get(i + 1))
    )
      flag('linked alternatives');
    if (!used.has(i) && !isConnector(w)) flag(w);
  }
  return { ...q, framing, unresolved: [...flags] };
}
