import { readFileSync } from 'node:fs';
import { catalogSchema, type Product } from '../schemas/catalog.ts';
import { clean, key, fieldKey, recover, sparse, type Fact, type Vocabulary } from './normalize.ts';

export type Variant = Product['variants'][number];
type Binding = { source: 'attribute' | 'option'; name: string; type: string; unit?: string };
/**
 * Turn a raw catalog into reusable in-memory indexes. Keep original products and derived facts
 * separate so a recovered value can be traced to its title.
 *
 * Flow: Validate the array, group titles and discover category paths, variant axes and field
 * bindings through observe. Reject duplicate product and SKU pairs. Once all values are known,
 * run sparse and recover so file order cannot determine which words are recognized.
 *
 * @example
 * Input: ingest([])
 * Output: Empty maps and sets, products: [], stats: { products: 0, variants: 0, ... }
 *
 * @example
 * Input: ingest(bundledCatalog)
 * Output: { stats: { products: 155, variants: 537, uniqueSkus: 534, recovered: 53, ... }, ... }
 */
export function ingest(raw: unknown) {
  const products = catalogSchema.parse(raw);
  const titles = new Map<string, Product[]>();
  const fields = new Map<string, Binding[]>(),
    leaves = new Map<string, string>(),
    parents = new Set<string>();
  const axes = new Map<Product, Set<string>>();
  const values: Vocabulary = new Map(),
    inferred = new Map<Product, Map<string, Fact>>();
  const stats = {
    products: products.length,
    variants: 0,
    uniqueSkus: 0,
    outOfStock: 0,
    unstructured: 0,
    recovered: 0,
    incomplete: 0,
  };
  const skus = new Set<string>(),
    ids = new Set<string>();
  /**
   * Record where a field came from and which values were actually seen. Retain distinct types
   * and units so later validation can spot conflicts.
   *
   * Flow: Normalize the field name and deduplicate its binding. Add known values to the
   * vocabulary, leaving blank or null values out.
   *
   * @example
   * Input: observe("size", "Large", "option")
   * Output: Returns undefined. The size vocabulary gains "l" and a string binding is recorded.
   *
   * @example
   * Input: observe("waist", null, "option", "in")
   * Output: Records an unknown-type binding with inch units, without adding "null" to the
   * vocabulary.
   */
  function observe(name: string, value: unknown, source: Binding['source'], unit?: string) {
    const k = fieldKey(name),
      bindings = fields.get(k) ?? [];
    const type =
      value == null || (typeof value === 'string' && !clean(value)) ? 'unknown' : typeof value;
    if (
      !bindings.some(
        (b) => b.name === name && b.source === source && b.type === type && b.unit === unit,
      )
    )
      bindings.push({ name, source, type, unit });
    fields.set(k, bindings);
    if (type === 'unknown') return;
    const set = values.get(k) ?? new Set<string>();
    set.add(key(k, String(value)));
    values.set(k, set);
  }
  for (const p of products) {
    axes.set(
      p,
      new Set(
        [
          ...p.option_types.map((a) => a.name),
          ...p.variants.flatMap((v) => Object.keys(v.options)),
        ].map(fieldKey),
      ),
    );
    const title = clean(p.title);
    const group = titles.get(title) ?? [];
    group.push(p);
    titles.set(title, group);
    const leaf = p.category_path.at(-1);
    if (leaf) leaves.set(clean(leaf), leaf);
    for (const label of p.category_path.slice(0, -1)) if (label) parents.add(clean(label));
    for (const [name, value] of Object.entries(p.attributes)) observe(name, value, 'attribute');
    for (const axis of p.option_types) observe(axis.name, null, 'option', axis.unit ?? undefined);
    for (const v of p.variants) {
      const id = JSON.stringify([p.product_id, v.sku]);
      if (ids.has(id)) throw Error('Duplicate product/SKU ' + id);
      ids.add(id);
      skus.add(v.sku);
      stats.variants++;
      if (!v.stock) stats.outOfStock++;
      for (const [name, value] of Object.entries(v.options))
        observe(
          name,
          value,
          'option',
          p.option_types.find((a) => a.name === name)?.unit ?? undefined,
        );
    }
  }
  stats.uniqueSkus = skus.size;
  for (const p of products.filter(sparse)) {
    stats.unstructured++;
    const facts = recover(p, values, leaves);
    if (facts.size) inferred.set(p, facts);
    if (
      (p.category_path.at(-1) || facts.has('category')) &&
      facts.has('material') &&
      facts.has('color') &&
      (facts.has('size') || facts.has('waist'))
    )
      stats.recovered++;
    else stats.incomplete++;
  }
  return { titles, axes, values, products, fields, leaves, parents, inferred, stats };
}
export type Catalog = ReturnType<typeof ingest>;
/**
 * Load a catalog snapshot at startup. A caller-supplied path takes precedence over CATALOG_PATH
 * and the bundled file.
 *
 * Flow: Read UTF-8 JSON, parse it and pass the result to ingest. Read, syntax and validation
 * errors propagate so startup cannot silently use partial data.
 *
 * @example
 * Input: loadCatalog() with default settings
 * Output: A Catalog containing the 155 bundled products.
 *
 * @example
 * Input: loadCatalog("broken.json") where the file contains only an opening brace
 * Output: Throws SyntaxError before ingestion.
 */
export function loadCatalog(
  path: string | URL = process.env.CATALOG_PATH ||
    new URL('../../data/catalog.json', import.meta.url),
) {
  return ingest(JSON.parse(readFileSync(path, 'utf8')));
}
export const catalog = loadCatalog();
