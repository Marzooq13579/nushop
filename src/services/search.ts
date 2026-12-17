import { catalog, type Catalog, type Variant } from '../catalog/index.ts';
import { category, clean, fieldKey, key, observedKey, unitKey } from '../catalog/normalize.ts';
import type { Product } from '../schemas/catalog.ts';
import type { Clause, Query } from '../schemas/query.ts';
import { resolveCategories } from './resolve.ts';
import { answerHelp } from './help.ts';

type Row = { p: Product; v: Variant };
type Scalar = string | number | boolean;
const builtins = new Set(['title', 'price', 'stock', 'category', 'brand', 'gender']);
function read(
  { p, v }: Row,
  field: string,
  index: Catalog,
  unit: string | null = null,
): Scalar | undefined {
  if (field === 'title') return p.title;
  if (field === 'price' || field === 'stock') return v[field];
  const inferred = index.inferred.get(p)?.get(field)?.value;
  if (field === 'category') return p.category_path.at(-1) ?? inferred;
  if (field === 'brand') return p.brand ?? undefined;

  if (field === 'gender' && !index.fields.has(field))
    return p.category_path.length > 1 &&
      /^(men|women|unisex|boys|girls)$/i.test(p.category_path[0] ?? '')
      ? p.category_path[0]!
      : undefined;
  const axes = p.option_types.filter((a) => fieldKey(a.name) === field);
  if (axes.length > 1) return;
  if (unit) {
    const requested = unitKey(unit);
    if (
      !(axes.length === 0 && field === 'waist' && inferred !== undefined && requested === 'in') &&
      unitKey(axes[0]?.unit ?? '') !== requested
    )
      return;
  }
  const bindings = index.fields.get(field) ?? [];
  const option = index.axes.get(p)?.has(field);
  const source = option ? v.options : p.attributes;
  const names = new Set(
    bindings
      .filter(
        (b) => b.source === (option ? 'option' : 'attribute') && Object.hasOwn(source, b.name),
      )
      .map((b) => b.name),
  );
  if (!names.size && !option) return inferred;
  if (names.size !== 1) return;
  const value = source[[...names][0]];
  return typeof value === 'string' && !clean(value) ? undefined : (value ?? undefined);
}
const number = (s: string) => Number(s.replace(/^(?:₹|inr|rs\.?)\s*|,/gi, ''));

function validate(c: Clause, index: Catalog) {
  const field = fieldKey(c.field);
  if (field === 'title') return c.unit || c.op !== 'anyOf' ? 'unsupported' : undefined;
  const bindings = (index.fields.get(field) ?? []).filter((b) => b.type !== 'unknown');
  if (!builtins.has(field) && !bindings.length) return 'unsupported';
  if (
    new Set(bindings.map((b) => b.type)).size > 1 ||
    ['attribute', 'option'].some(
      (source) => new Set(bindings.filter((b) => b.source === source).map((b) => b.name)).size > 1,
    )
  )
    return 'clarify';
  const units = new Set(bindings.map((b) => unitKey(b.unit ?? '')));
  if (!c.unit && units.size > 1) return 'clarify';
  if (
    c.unit &&
    !(field === 'price' ? /^(?:inr|rs\.?|₹)$/i.test(c.unit) : units.has(unitKey(c.unit)))
  )
    return 'unsupported';
  const type = ['price', 'stock'].includes(field) ? 'number' : (bindings[0]?.type ?? 'string');
  if (!['anyOf', 'noneOf'].includes(c.op) && (type !== 'number' || c.terms.length !== 1))
    return 'unsupported';
  if (
    type === 'number' &&
    c.terms.some(
      (t) => !(field === 'stock' && clean(t) === 'in stock') && !Number.isFinite(number(t)),
    )
  )
    return 'unsupported';
  if (
    type === 'boolean' &&
    c.terms.some((t) => fieldKey(t) !== field && !/^(true|false|yes|no)$/i.test(t))
  )
    return 'unsupported';
  if (field === 'category') {
    const levels = c.terms.map((t) => (index.parents.has(clean(t)) ? 'parent' : 'leaf'));
    if (new Set(levels).size > 1) return 'clarify';
  }
  for (const t of c.terms) {
    const leaf = category(t, index.leaves);
    if (
      field === 'category' &&
      !index.leaves.has(leaf) &&
      !index.parents.has(leaf) &&
      [...index.values.values()].some((values) => values.has(clean(t)))
    )
      return 'clarify';
    if (
      !builtins.has(field) &&
      type === 'string' &&
      !index.values.get(field)?.has(key(field, t)) &&
      [...index.values].some(([k, v]) => k !== field && v.has(clean(t)))
    )
      return 'clarify';
    if (
      field !== 'category' &&
      index.leaves.has(leaf) &&
      !index.values.get(field)?.has(key(field, t))
    )
      return 'clarify';
  }
}
function compile(c: Clause, index: Catalog) {
  const field = fieldKey(c.field);
  const terms = c.terms.map((t) =>
    field === 'category'
      ? category(t, index.leaves)
      : observedKey(field, t, index.values.get(field)),
  );
  const test = (row: Row) => {
    if (field === 'category' && terms.every((t) => !index.leaves.has(t) && index.parents.has(t))) {
      const hit = row.p.category_path.slice(0, -1).some((x) => x && terms.includes(clean(x)));
      return c.op === 'anyOf'
        ? hit
        : c.op === 'noneOf' &&
            !hit &&
            row.p.category_path.length > 1 &&
            row.p.category_path.every(Boolean);
    }
    if (
      field === 'category' &&
      c.op === 'noneOf' &&
      terms.some((t) => !index.leaves.has(t)) &&
      row.p.category_path.some((x) => !x)
    )
      return false;
    const value = read(row, field, index, c.unit);
    if (value === undefined) return false;
    if (field === 'stock' && terms.includes('in stock'))
      return c.op === 'anyOf' && typeof value === 'number' && value > 0;
    if (c.op === 'anyOf' || c.op === 'noneOf') {
      if (
        typeof value === 'boolean' &&
        terms.some((t) => fieldKey(t) !== field && !['true', 'false', 'yes', 'no'].includes(t))
      )
        return false;
      if (typeof value === 'number' && terms.some((t) => !Number.isFinite(number(t)))) return false;
      const match = terms.some((t) => {
        if (typeof value === 'boolean') {
          if (fieldKey(t) === field) return value;
          if (!['true', 'false', 'yes', 'no'].includes(t)) return false;
          return value === (t === 'yes' || t === 'true');
        }
        if (typeof value === 'number') return number(t) === value;
        if (field === 'material' && c.op === 'noneOf')
          return (' ' + clean(value).replace(/[^\p{L}\d]+/gu, ' ') + ' ').includes(' ' + t + ' ');
        return key(field, value) === t;
      });
      return c.op === 'anyOf' ? match : !match;
    }
    if (typeof value !== 'number') return false;
    const n = number(terms[0]);
    switch (c.op) {
      case 'gt':
        return value > n;
      case 'gte':
        return value >= n;
      case 'lt':
        return value < n;
      case 'lte':
        return value <= n;
    }
  };
  return { field, test };
}
// Signals never change eligibility. Only real facts on this row can score.
function ranker(query: Query, index: Catalog) {
  const preferences = new Set(query.preferences.map(clean));
  const signals = (query.signals ?? []).filter((s) => preferences.has(clean(s.preference)));
  const cheap = signals.some((s) => s.field === 'price' && s.prefer.includes('lower'));
  const fields = [...index.fields.keys(), 'brand'];
  function score(row: Row) {
    if (!preferences.size) return 0;
    const facts = new Map(
      fields.map((field) => [field, clean(String(read(row, field, index) ?? ''))]),
    );
    let score = 0;
    for (const preference of preferences) {
      const literal = [...facts.values()].some(
        (value) =>
          value &&
          (' ' + preference + ' ').includes(' ' + value + ' ') &&
          !signals.some(
            (s) => clean(s.preference) === preference && s.avoid.some((v) => clean(v) === value),
          ),
      );
      let positive = false,
        negative = false;
      for (const s of signals) {
        if (clean(s.preference) !== preference) continue;
        const value = facts.get(fieldKey(s.field));
        if (!value) continue;
        positive ||= s.prefer.some((v) => clean(v) === value);
        negative ||= s.avoid.some((v) => clean(v) === value);
      }
      score += (literal ? 3 : Number(positive)) - Number(negative);
    }
    return score;
  }
  return { score, cheap };
}
function present(row: Row, index: Catalog) {
  const { p, v } = row;
  return {
    productId: p.product_id,
    sku: v.sku,
    title: p.title,
    options: v.options,
    price: v.price,
    stock: v.stock,
    category: read(row, 'category', index) ?? null,
    color: read(row, 'color', index) ?? null,
    size: read(row, 'size', index) ?? null,
    waist: read(row, 'waist', index) ?? null,
    inseam: read(row, 'inseam', index) ?? null,
    material: read(row, 'material', index) ?? null,
    recovered: Object.fromEntries(index.inferred.get(p) ?? []),
  };
}
export function search(
  input: Query,
  index: Catalog = catalog,
  limit?: number | 'products',
  maxResults = 3,
) {
  const query = resolveCategories(input, index);
  const title =
    query.hard.length > 0 &&
    query.hard[0].field === 'title' &&
    query.hard[0].terms.length === 1 &&
    query.hard[0].op === 'anyOf'
      ? clean(query.hard[0].terms[0])
      : null;
  const products = title ? (index.titles.get(title) ?? []) : index.products;
  limit ??= title && query.hard.length === 1 ? Infinity : maxResults;
  const empty = { query, results: [], alternatives: [], total: 0 };
  if (query.reference || query.unresolved.length)
    return {
      ...empty,
      status: 'clarify',
      message: 'Please clarify ' + (query.reference || query.unresolved.join(', ')) + '.',
    };
  if (query.intent === 'help')
    return { ...empty, ...answerHelp(query.message ?? '', query.support) };
  if (query.intent === 'out_of_scope')
    return {
      ...empty,
      status: 'out_of_scope',
      message: 'I can help with clothing or store policies.',
    };
  if (
    query.intent === 'clarification' ||
    (!query.hard.length && !query.preferences.length && query.sort === 'relevance')
  )
    return {
      ...empty,
      status: 'clarify',
      message:
        'Please clarify ' +
        (query.unresolved.join(', ') || query.reference || 'the item you want') +
        '.',
    };
  for (const clause of query.hard) {
    const status = validate(clause, index);
    if (status)
      return {
        ...empty,
        status,
        field: clause.field,
        message: 'Cannot reliably verify ' + clause.field + ' with those values or units.',
      };
  }
  const checks = query.hard.map((c) => compile(c, index));
  const { score, cheap } = ranker(query, index);
  const direction = query.sort === 'price_desc' ? -1 : query.sort === 'price_asc' || cheap ? 1 : 0;
  type Hit = Row & { score: number };
  const hits: Hit[] = [];
  const compare = (a: Hit, b: Hit) =>
    direction * (a.v.price - b.v.price) ||
    b.score - a.score ||
    a.v.price - b.v.price ||
    a.p.product_id.localeCompare(b.p.product_id) ||
    a.v.sku.localeCompare(b.v.sku);
  // A near miss is eligible only when one known fact fails one supported clause.
  function difference(row: Row, failed: number) {
    const clause = query.hard[failed];
    const field = checks[failed].field;
    const value = read(row, field, index, clause.unit);
    if (value === undefined) return;
    const requested = clause.terms.join(' or ');
    if (field === 'price' && ['lt', 'lte', 'gt', 'gte'].includes(clause.op)) {
      const bound = number(clause.terms[0]);
      const distance = Math.abs(row.v.price - bound);
      const side = ['lt', 'lte'].includes(clause.op) ? 'above' : 'below';
      const amount = '₹' + bound.toLocaleString('en-IN');
      const reason =
        distance === 0
          ? 'Exactly ' + amount + ' instead of ' + (side === 'above' ? 'under ' : 'over ') + amount
          : '₹' +
            distance.toLocaleString('en-IN', { maximumFractionDigits: 2 }) +
            ' ' +
            side +
            ' your ' +
            amount +
            (side === 'above' ? ' limit' : ' minimum');
      return { field, reason, distance };
    }
    if (
      clause.op !== 'anyOf' ||
      typeof value !== 'string' ||
      (builtins.has(field) && field !== 'brand')
    )
      return;
    return {
      field,
      reason:
        (field === 'color' ? 'Colour' : field[0].toUpperCase() + field.slice(1)) +
        ': ' +
        String(value) +
        ' instead of ' +
        requested,
      distance: 0,
    };
  }
  type Difference = NonNullable<ReturnType<typeof difference>>;
  const best = new Map<string, { hit: Hit; change: Difference }>();
  const details = new Map<Product, Map<string, Difference>>();
  for (const p of products)
    for (const v of p.variants) {
      if (!v.stock) continue;
      const row = { p, v };
      let failed = -1;
      for (const [i, check] of checks.entries()) {
        if (check.test(row)) continue;
        if (failed >= 0) {
          failed = -2;
          break;
        }
        failed = i;
      }
      if (failed === -2) continue;
      if (failed === -1) {
        hits.push({ ...row, score: score(row) });
        continue;
      }
      const change = difference(row, failed);
      if (!change) continue;
      const reasons = details.get(p) ?? new Map<string, Difference>();
      reasons.set(v.sku, change);
      details.set(p, reasons);
      if (hits.length) continue;
      const hit = { ...row, score: score(row) };
      const old = best.get(change.field);
      if (
        !old ||
        change.distance < old.change.distance ||
        (change.distance === old.change.distance && compare(hit, old.hit) < 0)
      )
        best.set(change.field, { hit, change });
    }
  function card(hit: Hit) {
    return { ...present(hit, index), closeVariants: Object.fromEntries(details.get(hit.p) ?? []) };
  }
  const alternatives = hits.length
    ? []
    : [...best.values()]
        .sort((a, b) => {
          const order = ['color', 'price', 'size'];
          const rank = (field: string) => (order.includes(field) ? order.indexOf(field) : 3);
          return rank(a.change.field) - rank(b.change.field) || compare(a.hit, b.hit);
        })
        .slice(0, maxResults)
        .map(({ hit, change }) => ({
          ...card(hit),
          matchingSkus: [],
          relaxed: change.field,
          reason: change.reason,
        }));
  hits.sort(compare);
  // The first hit for a product is its best-ranked matching variant.
  // Send a single card and the matching SKU list, so paging needs no new extraction.
  function groupProducts() {
    const cards = new Map<string, ReturnType<typeof card> & { matchingSkus: string[] }>();
    for (const hit of hits) {
      const id = hit.p.product_id;
      const existing = cards.get(id);
      if (existing) existing.matchingSkus.push(hit.v.sku);
      else cards.set(id, { ...card(hit), matchingSkus: [hit.v.sku] });
    }
    return Array.from(cards.values());
  }
  return {
    query,
    total: hits.length,
    status: hits.length ? 'matched' : 'empty',
    results:
      limit === 'products' ? groupProducts() : hits.slice(0, limit).map((h) => present(h, index)),
    alternatives,
    message: hits.length
      ? null
      : 'No in-stock variant could be verified against every requirement.',
  };
}
