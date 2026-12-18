import { catalog, type Catalog, type Variant } from '../catalog/index.ts';
import { category, clean, fieldKey, key, observedKey, unitKey } from '../catalog/normalize.ts';
import type { Product } from '../schemas/catalog.ts';
import type { Clause, Query } from '../schemas/query.ts';
import { resolveCategories } from './resolve.ts';
import { answerHelp } from './help.ts';

type Row = { p: Product; v: Variant };
type Scalar = string | number | boolean;
const builtins = new Set(['title', 'price', 'stock', 'category', 'brand', 'gender']);
/**
 * Read a fact for one product and variant using the appropriate source and unit. Missing or
 * ambiguous data returns undefined so another variant cannot supply the value.
 * When a field varies by SKU, read it from that variant. A product-wide attribute could describe
 * a different option.
 *
 * Price and stock come directly from the SKU. For other fields, check option axes before shared
 * attributes or recovered facts. An incompatible measurement unit produces undefined, distinct
 * from a genuine zero.
 *
 * @example
 * Input: row = { p: {...}, v: { price: 750, stock: 1, ... } }, field = "price"
 * Output: 750
 *
 * @example
 * Input: row = { p, v: { stock: 0, ... } }, field = "stock"
 * Output: 0 (known sold-out stock, distinct from missing data)
 */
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
/**
 * Remove currency prefixes and thousands separators before numeric comparisons. Invalid numeric
 * text yields NaN.
 * The result is used for arithmetic comparisons, avoiding alphabetical ordering such as "900"
 * after "1500".
 *
 * @example
 * Input: "INR 1,500"
 * Output: 1500
 *
 * @example
 * Input: "unknown"
 * Output: NaN
 */
const number = (s: string) => Number(s.replace(/^(?:₹|inr|rs\.?)\s*|,/gi, ''));

/**
 * Check whether field, operator, unit and terms can be evaluated reliably. Return undefined for
 * a valid clause, clarify for ambiguity or unsupported for incompatible inputs.
 * This check runs before the scan. A unit mismatch should not look like a valid search that
 * found no stock.
 *
 * Conflicting catalog types or multiple possible units can make a field ambiguous. A term known
 * under another field may indicate a parsing mistake, while an unseen term may simply yield no
 * matches.
 *
 * @example
 * Input: { field: "price", op: "lt", terms: ["1500"], unit: "cm", ... }
 * Output: "unsupported"
 *
 * @example
 * Input: { field: "price", op: "lte", terms: ["1500"], unit: "INR", ... }
 * Output: undefined (the clause can be evaluated)
 */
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
/**
 * Normalize clause terms once and return a reusable predicate for the variant scan.
 * The returned function remembers the field and normalized terms, so each call needs only the
 * next row.
 *
 * Resolve category terms against catalog leaves and other terms against observed field values.
 * The predicate captures these terms and the operator so every SKU is evaluated consistently.
 *
 * @example
 * Input: { field: "price", op: "lt", terms: ["1500"], unit: null, ... }
 * Output: { field: "price", test: function } where test({ p, v: { price: 1499, ... } }) returns
 *   true
 *
 * @example
 * Input: { field: "stock", op: "gt", terms: ["0"], unit: null, ... }
 * Output: { field: "stock", test: function } where test({ p, v: { stock: 0, ... } }) returns
 *   false
 */
function compile(c: Clause, index: Catalog) {
  const field = fieldKey(c.field);
  const terms = c.terms.map((t) =>
    field === 'category'
      ? category(t, index.leaves)
      : observedKey(field, t, index.values.get(field)),
  );
  /**
   * Evaluate the compiled clause on one row. A missing value cannot prove an exclusion, and
   * strict comparisons reject equality.
   * For anyOf, one allowed value is enough. Separate clauses must still agree on the same
   * variant.
   *
   * Parent categories use the product path. Other fields use the current row's value. A material
   * exclusion checks whole words, so excluding cotton also rules out stretch cotton. Positive
   * material matching uses equality.
   *
   * @example
   * Input: Compiled price < 1500, row = { p, v: { price: 1500, ... } }
   * Output: false
   *
   * @example
   * Input: Compiled price <= 1500, row = { p, v: { price: 1500, ... } }
   * Output: true (the upper bound is inclusive)
   */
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
/**
 * Prepare a preference scorer and detect a lower-price signal. These affect ordering only after
 * hard filters pass.
 * Only signals tied to an actual shopper preference contribute, so stray model suggestions
 * cannot influence ordering.
 *
 * The score function evaluates a single row. The separate cheap flag tells the comparator to
 * prefer lower prices unless an explicit price sort takes precedence.
 *
 * @example
 * Input: query = { preferences: ["affordable"], signals: [{ preference: "affordable", field:
 *   "price", prefer: ["lower"], avoid: [] }], ... }
 * Output: { score: function, cheap: true }
 *
 * @example
 * Input: query = { preferences: [], signals: [], ... }
 * Output: { score: function, cheap: false } with score(row) equal to 0
 */
function ranker(query: Query, index: Catalog) {
  const preferences = new Set(query.preferences.map(clean));
  const signals = (query.signals ?? []).filter((s) => preferences.has(clean(s.preference)));
  const cheap = signals.some((s) => s.field === 'price' && s.prefer.includes('lower'));
  const fields = [...index.fields.keys(), 'brand'];
  /**
   * Reward literal preferences and supported positive signals, and penalize avoided facts
   * without excluding the variant.
   * A literal match earns three points. A positive signal alone earns one, and an avoided value
   * subtracts one per preference.
   *
   * Evaluate each preference independently against this row's facts. Several positive signals
   * for one preference do not keep adding points. An unknown fact contributes no signal.
   *
   * @example
   * Input: preferences = ["cotton"], no signals, row with material = "cotton"
   * Output: 3
   *
   * @example
   * Input: preferences = ["subtle"], one signal avoiding "striped" for "subtle", row with
   *   pattern "striped" and no literal match
   * Output: -1 (the row stays eligible)
   */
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
/**
 * Convert a matched row into an offer for the client. Include recovered evidence and use null
 * for unavailable display fields.
 * The product supplies the title and ID, while the featured SKU supplies the selling price and
 * remaining stock.
 *
 * @example
 * Input: row = { p: { product_id: "P-04211", ... }, v: { sku: "RV-KU-BLA-XXL-279", price: 750,
 *   stock: 1, ... } }
 * Output: { productId: "P-04211", sku: "RV-KU-BLA-XXL-279", price: 750, stock: 1, color:
 *   "Black", size: "XXL", ... }
 *
 * @example
 * Input: row = { p: { product_id: "P2", ... }, v: { sku: "B", price: 900, stock: 2, ... } }, no
 *   recorded or inferred size
 * Output: { productId: "P2", sku: "B", size: null, price: 900, stock: 2, ... }
 */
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
/**
 * Route help and clarification requests, then evaluate product queries against in-stock
 * variants. Count all exact hits before limiting or grouping. Show one-condition alternatives
 * only if no exact hit exists.
 * The scan skips sold-out rows. After a second failed condition, a row cannot qualify even as a
 * close match.
 *
 * Start with the title index when possible, otherwise scan the catalog. Validate and compile
 * filters once, then check them against each in-stock SKU.
 *
 * Track near misses separately by failed field. Prefer the smallest price gap and break ties
 * using the regular result order. Any exact hit suppresses the alternatives list.
 *
 * Finally sort and limit offers or group them by product. Two matching sizes can produce one
 * card while the total remains two.
 *
 * @example
 * Input: input = { intent: "product_search", hard: [white, shirt, sizeXL], ... }, limit = 1
 *   (names represent clauses)
 * Output: { status: "matched", total: 3, results: [{ price: 750, size: "XL", ... }],
 *   alternatives: [], ... }
 *
 * @example
 * Input: input = { intent: "product_search", unresolved: ["waist"], reference: null, ... }
 * Output: { status: "clarify", total: 0, results: [], alternatives: [], message: "Please
 *   clarify waist.", ... }
 */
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
  /**
   * Compare hits by requested price direction, preference score, price and stable identifiers. A
   * negative result places a first.
   * Product ID and SKU break remaining ties, keeping pagination stable when several offers have
   * the same score and price.
   *
   * @example
   * Input: direction = 1, a.v.price = 750, b.v.price = 900
   * Output: -150
   *
   * @example
   * Input: direction = 0, a.score = 1, b.score = 3
   * Output: 2 (b ranks ahead of a)
   */
  const compare = (a: Hit, b: Hit) =>
    direction * (a.v.price - b.v.price) ||
    b.score - a.score ||
    a.v.price - b.v.price ||
    a.p.product_id.localeCompare(b.p.product_id) ||
    a.v.sku.localeCompare(b.v.sku);
  /**
   * Explain one known, relaxable mismatch. Return undefined for missing values or constraints
   * that cannot safely be relaxed.
   * Price differences include the distance from the bound. A price exactly at a strict limit
   * gets its own explanation.
   *
   * The caller supplies the index of the single failed clause. Price gaps are absolute amounts
   * in rupees. Text mismatches name both values. Category changes and exclusions are never
   * offered as relaxations.
   *
   * @example
   * Input: failed = 0, query.hard[0] requires Teal, row has color Black
   * Output: { field: "color", reason: "Colour: Black instead of Teal", distance: 0 }
   *
   * @example
   * Input: failed = 0, query.hard[0] requires price < 1500, row.v.price = 1800
   * Output: { field: "price", distance: 300, reason: "₹300 above your ₹1,500 limit" }
   */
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
  /**
   * Attach known near-miss reasons for sibling SKUs so the detail panel can explain why variants
   * differ.
   * The reasons are keyed by SKU so the UI can label each sibling without changing which offer
   * is featured.
   *
   * @example
   * Input: hit = { p, v: { sku: "A", ... }, score: 0 }, no recorded mismatches for p
   * Output: { sku: "A", closeVariants: {}, ... }
   *
   * @example
   * Input: Featured SKU A with sibling B recorded as a size mismatch in details
   * Output: { sku: "A", closeVariants: { B: { field: "size", distance: 0, reason: "Size: S
   *   instead of XL" } }, ... }
   */
  function card(hit: Hit) {
    return { ...present(hit, index), closeVariants: Object.fromEntries(details.get(hit.p) ?? []) };
  }
  const alternatives = hits.length
    ? []
    : [...best.values()]
        .sort((a, b) => {
          const order = ['color', 'price', 'size'];
          /**
           * Prioritize which constraint to relax when displaying alternatives. Colour appears
           * before price, size and other fields.
           * Lower numbers appear first. This ordering applies only to alternatives and never
           * changes the exact result order.
           *
           * @example
           * Input: "price"
           * Output: 1
           *
           * @example
           * Input: "brand"
           * Output: 3 (other fields follow colour, price and size)
           */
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
  /**
   * Collect ranked hits into one card per product. Keep the highest-ranked offer featured and
   * retain all matching SKUs for the detail view.
   * The scan has already sorted the hits. The first SKU represents the card, and later matches
   * append to its SKU list.
   *
   * @example
   * Input: Captured hits for product P1 in order with SKUs A and B
   * Output: [{ productId: "P1", sku: "A", matchingSkus: ["A", "B"], ... }]
   *
   * @example
   * Input: Ranked hits P1/A, P2/B, P1/C
   * Output: [{ productId: "P1", sku: "A", matchingSkus: ["A", "C"], ... }, { productId: "P2",
   *   sku: "B", matchingSkus: ["B"], ... }]
   */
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
