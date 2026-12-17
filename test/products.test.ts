import { ingest } from '../src/catalog/index.ts';
import { verify } from '../src/services/evidence.ts';
import { productPage } from '../client/pages.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuery } from '../src/services/query.ts';
import { search } from '../src/services/search.ts';
import { plan, term, understatedSignals } from './helpers.ts';

test('grouped cards cover all matching variants once and preserve cheapest order', () => {
  const query = plan(
    term('material', 'chanderi'),
    term('category', 'kurta'),
    term('price', '1300', 'lt'),
  );
  const grouped = search(query, undefined, 'products');
  assert.equal(grouped.total, 7);
  const first = productPage(grouped.results, 0);
  const next = productPage(grouped.results, 1);
  assert.equal(first.pages, 2);
  assert.equal(first.items.length, 3);
  assert.equal(next.items.length, 1);
  assert.equal(next.items[0].sku, 'GEN-8470');
  assert.deepEqual([...first.items, ...next.items], productPage(grouped.results, 1, true).items);
  assert.deepEqual(
    grouped.results.map((r) => r.price),
    [750, 800, 1050, 1150],
  );
  assert.equal(grouped.results[3].sku, 'GEN-8470');
  const keys = grouped.results.flatMap((v) => {
    if (!('matchingSkus' in v)) throw Error('Missing grouped SKUs');
    return (v.matchingSkus as string[]).map((s) => [v.productId, s]);
  });
  assert.deepEqual(
    keys.sort(),
    search(query, undefined, Infinity)
      .results.map((v) => [v.productId, v.sku])
      .sort(),
  );
});
test('whole noun phrase quotes can describe different words but cannot reuse a word', async () => {
  for (const [modifier, field, noun, total] of [
    ['white', 'color', 'shirt', 23],
    ['linen', 'material', 'shirts', 28],
    ['sequin', 'embellishment', 'dress', 8],
  ] as const) {
    const quote = modifier + ' ' + noun;
    const cap = modifier === 'sequin' ? [term('price', '3000', 'lt', 'under 3000')] : [];
    const message = quote + (cap.length ? ' under 3000' : '');
    const q = await parseQuery({ message }, async () =>
      plan(term('category', noun, 'anyOf', quote), term(field, modifier, 'anyOf', quote), ...cap),
    );
    assert.equal(search(q).total, total);
  }
  const q = await parseQuery({ message: 'navy shirt' }, async () =>
    plan(term('color', 'navy'), term('brand', 'navy'), term('category', 'shirt')),
  );
  assert.equal(search(q).status, 'clarify');
});
test('model controls intent, priority and sorting with literal evidence', async () => {
  const message = 'formal trousers';
  const hard = await parseQuery({ message }, async () =>
    plan(term('category', 'trousers'), term('occasion', 'formal')),
  );
  const soft = await parseQuery({ message }, async () => ({
    ...plan(term('category', 'trousers')),
    preferences: ['formal'],
  }));
  assert.equal(hard.hard.length, 2);
  assert.equal(soft.hard.length, 1);
  assert.deepEqual(soft.preferences, ['formal']);
  assert.ok(search(hard).total < search(soft).total);
  const sorted = await parseQuery(
    { message: 'Would you mind finding trousers from priciest down' },
    async () => ({
      ...plan(term('category', 'trousers')),
      framing: ['Would you mind finding'],
      sortQuote: 'from priciest down',
      sort: 'price_desc',
    }),
  );
  assert.deepEqual(sorted.unresolved, []);
  assert.equal(sorted.sort, 'price_desc');
});
test('a single occurrence cannot be both mandatory and preferred', async () => {
  const q = await parseQuery({ message: 'something for a wedding, not too flashy' }, async () => ({
    ...plan(term('occasion', 'wedding')),
    preferences: ['wedding', 'not too flashy'],
  }));
  assert.equal(search(q).status, 'clarify');
  assert.deepEqual(q.unresolved, ['wedding']);
});
test('framing cannot hide a reference, price, exclusion, or catalog value', async () => {
  for (const fragment of ['is this available', 'under 1000', 'without cotton', 'navy', 'waist']) {
    const q = await parseQuery({ message: fragment + ' shirts' }, async () => ({
      ...plan(term('category', 'shirts')),
      framing: [fragment],
    }));
    assert.equal(search(q).status, 'clarify', fragment);
  }
  const q = await parseQuery({ message: 'white shirt but not the expensive ones' }, async () => ({
    ...plan(term('category', 'shirt'), term('color', 'white')),
    preferences: ['not the expensive ones'],
    framing: ['I am looking for'],
  }));
  assert.equal(search(q).total, 23);
  assert.deepEqual(q.framing, []);
});
test('measurement labels before and after inch values stay attached to the correct field', async () => {
  const waist = term('waist', '32', 'anyOf', '32 inch', 'inch');
  const full = await parseQuery(
    { message: 'Fit Slim Polyester Trousers of 32 inch in waist' },
    async () =>
      plan(term('fit', 'Slim'), term('material', 'Polyester'), term('category', 'Trousers'), waist),
  );
  assert.deepEqual(full.unresolved, []);
  assert.equal(search(full).status, 'empty');
  assert.equal(search(full).alternatives[0]?.relaxed, 'material');
  for (const message of ['waist width of 32 inch', '32 inch in waist', 'waist size of 32 inch']) {
    const parsed = await parseQuery({ message }, async () => plan(waist));
    assert.deepEqual(parsed.unresolved, []);
    assert.equal(search(parsed).total, 22);
  }
  for (const message of [
    'inseam length of 32 inch',
    'width of 32 inch',
    '32 inch in waist inseam 30',
  ]) {
    const parsed = await parseQuery({ message }, async () => plan(waist));
    assert.equal(search(parsed).status, 'clarify');
  }
});
test('new numeric fields and new preference wording need no parser rules', () => {
  const index = ingest([
    {
      product_id: 'case',
      title: 'Bag',
      category_path: ['Bags'],
      option_types: [{ name: 'capacity', unit: 'litres' }],
      variants: [{ sku: 'A', stock: 3, price: 500, options: { capacity: 18 } }],
    },
  ]);
  for (const message of ['capacity rated at 18 litres', '18 litres of usable capacity']) {
    const q = verify(message, plan(term('capacity', '18', 'anyOf', message, 'litres')), index);
    assert.deepEqual(q.unresolved, []);
    assert.equal(search(q, index).total, 1);
  }
  const q = verify(
    'capacity 18 ml',
    plan(term('capacity', '18', 'anyOf', 'capacity 18 ml', 'ml')),
    index,
  );
  assert.equal(search(q, index).status, 'unsupported');
  const style = verify(
    'bags with a retro vibe',
    { ...plan(term('category', 'bags')), preferences: ['retro vibe'] },
    index,
  );
  assert.deepEqual(style.unresolved, []);
});
test('measurements cannot conceal a price, catalog value or conflicting unit', () => {
  const bound = verify(
    'waist under 32 inch',
    plan(term('waist', '32', 'anyOf', 'waist under 32 inch', 'inch')),
  );
  assert.equal(bound.hard[0].op, 'lt');
  assert.ok(search(bound).results.every((r) => Number(r.waist) < 32));
  for (const message of ['waist navy 32 inch', 'waist 32 cm', 'waist 32 inch under 1500']) {
    const q = verify(message, plan(term('waist', '32', 'anyOf', message, 'inch')));
    assert.equal(search(q).status, 'clarify', message);
  }
});
test('replay overlapping conversational text from the live occasion request', async () => {
  const q = await parseQuery({ message: 'something for a wedding, not too flashy' }, async () => ({
    ...plan(),
    preferences: ['something for a wedding', 'not too flashy'],
    framing: ['something for a', 'not too flashy'],
    signals: understatedSignals,
  }));
  assert.deepEqual(q.unresolved, []);
  const r = search(q);
  assert.equal(r.total, 436);
  assert.equal(r.results[0].productId, 'P-04013');
  assert.equal(r.results[0].price, 2599);
});
