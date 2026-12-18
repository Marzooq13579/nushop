import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import type { Product } from '../src/schemas/catalog.ts';
export const raw: Product[] = JSON.parse(
  readFileSync(new URL('../data/catalog.json', import.meta.url), 'utf8'),
);
export const sparse = new Map(
  readFileSync(new URL('sparse.csv', import.meta.url), 'utf8')
    .trim()
    .split(/\r?\n/)
    .slice(1)
    .map((line) => {
      const [id, category, material, color, measure, cut] = line.split(',');
      return [id, { category, material, color, cut, measure }];
    }),
);
assert.equal(sparse.size, 53);
export const rows = raw
  .flatMap((p) =>
    p.variants.map((v) => {
      const s = sparse.get(p.product_id);
      return {
        productId: p.product_id,
        sku: v.sku,
        options: v.options,
        price: v.price,
        stock: v.stock,
        brand: p.brand,
        category: p.category_path.at(-1) ?? s?.category,
        color: v.options.color ?? s?.color,
        size: v.options.size ?? (s?.measure.startsWith('W') ? undefined : s?.measure),
        waist:
          v.options.waist ?? (s?.measure.startsWith('W') ? Number(s.measure.slice(1)) : undefined),
        inseam: v.options.inseam,
        material: String(p.attributes.material ?? s?.material).toLowerCase(),
      };
    }),
  )
  .filter((r) => r.stock > 0)
  .sort(
    (a, b) =>
      a.price - b.price || a.productId.localeCompare(b.productId) || a.sku.localeCompare(b.sku),
  );
type Card = { productId: string; sku: string; price: number; stock: number; options: unknown };
/**
 * Serialize both identifiers for comparisons. Repeated SKU strings across products must remain
 * separate offers.
 *
 * @example
 * Input: { productId: "P1", sku: "A", ... }
 * Output: '["P1","A"]'
 *
 * @example
 * Input: { productId: "P2", sku: "A", ... }
 * Output: '["P2","A"]'
 */
export const identity = ({ productId, sku }: Card) => JSON.stringify([productId, sku]);
/**
 * Compare search output against independent offer rows. Matching counts alone would miss wrong
 * SKU selection or ordering.
 *
 * Flow: Check the identity set, then compare each position for identity, positive stock, price,
 * stock count and options.
 *
 * @example
 * Input: Identical actual and expected arrays with positive stock
 * Output: Returns undefined after all checks.
 *
 * @example
 * Input: Same SKU at price 800 in actual and 750 in expected
 * Output: Throws an assertion error on price.
 */
export function verifyCards(actual: Card[], expected: Card[]) {
  assert.deepEqual(actual.map(identity).sort(), expected.map(identity).sort());
  for (const [i, a] of actual.entries()) {
    const b = expected[i];
    assert.equal(identity(a), identity(b));
    assert.ok(a.stock > 0);
    assert.equal(a.price, b.price);
    assert.equal(a.stock, b.stock);
    assert.deepEqual(a.options, b.options);
  }
}
