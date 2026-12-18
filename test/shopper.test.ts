import { observedKey, category } from '../src/catalog/normalize.ts';
import { resolveCategories } from '../src/services/resolve.ts';
import { catalog } from '../src/catalog/index.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plan, term } from './helpers.ts';
import { parseQuery } from '../src/services/query.ts';
import { search } from '../src/services/search.ts';
import { previousSearch } from '../client/pages.ts';
import type { Query } from '../src/schemas/query.ts';
/**
 * Run a supplied extraction through the normal parser with optional previous context. This
 * separates follow-up behaviour from model variability.
 *
 * @example
 * Input: parse("shirts", plan(shirts))
 * Output: Resolves to a standalone shirt plan.
 *
 * @example
 * Input: parse("XL", an XL follow-up draft, previous shirt plan)
 * Output: Resolves to a plan containing both the inherited category and size XL.
 */
const parse = (message: string, q: Query, previous?: Query) =>
  parseQuery({ message, previous }, async () => q);
const shirts = term('category', 'shirts');
test('title with a budget stays anchored to exact catalog rows', async () => {
  /**
   * Fail immediately if a known title lookup unexpectedly calls the provider. Passing tests
   * resolve the title before this stub runs.
   *
   * @example
   * Input: Unexpected provider invocation for an exact title
   * Output: Rejected promise with Error("unexpected model call").
   *
   * @example
   * Input: Unexpected provider invocation for a recognized title and price bound
   * Output: The same rejection, exposing a regression in the local shortcut.
   */
  const noModel = async () => {
    throw Error('unexpected model call');
  };
  for (const [title, sku, amount] of [
    ['Chanderi Kurta - Off White - XXL', 'GEN-8470', 1150],
    ['Anchor Fit Slim Polyester Blend Trousers', 'AF-TR-NAV-32-30-496', 2700],
    ['NuShop Essentials Slim Fit Striped Poplin Shirt', 'NE-SH-SKY-L-128', 1250],
    ['Sutra Regular Fit Striped Linen Shirt', 'SU-SH-BEI-M-904', 1700],
    ['Loom & Co Sequin Maxi Dress', 'LC-DR-IVO-M-551', 1200],
    ['NuShop Essentials Slim Linen Blend Trousers', 'NE-TR-OLI-36-32-235', 2100],
    ['NuShop Essentials Relaxed Fit Printed Oxford Cotton Shirt', 'NE-SH-WHI-S-119', 2250],
  ] as const) {
    for (const op of ['under', 'up to']) {
      const q = await parseQuery(
        { message: title + ' ' + op + ' ₹' + amount.toLocaleString('en-IN') },
        noModel,
      );
      const r = search(q, undefined, Infinity);
      assert.equal(
        r.results.some((x) => x.sku === sku),
        op === 'up to',
      );
      assert.ok(r.results.every((x) => x.title === title && x.price <= amount));
    }
  }
  let calls = 0;
  await parseQuery({ message: 'Loom & Co Sequin Maxi Dress under 1300 in pink' }, async () => {
    calls++;
    return plan();
  });
  assert.equal(calls, 1);
});
test('numeric punctuation and scaling cannot change a shopper amount', async () => {
  for (const [quote, number, expected] of [
    ['under ₹1,300', '1300', 'lt'],
    ['1300 se kam', '1300', 'lt'],
    ['1300 tak', '1300', 'lte'],
    ['₹1,300 or less', '1300', 'lte'],
    ['below 1.3k', '1300', 'lt'],
    ['1300 से कम', '1300', 'lt'],
  ]) {
    const msg = 'shirts ' + quote;
    const q = await parse(msg, plan(shirts, term('price', number, 'gt', quote)));
    assert.deepEqual(q.unresolved, [], msg);
    assert.equal(q.hard[1].op, expected);
    assert.equal(Number(q.hard[1].terms[0].replaceAll(',', '')), 1300);
    const bad = await parse(msg, plan(shirts, term('price', '1800', 'lt', quote)));
    assert.equal(search(bad).status, 'clarify');
  }
});
test('inclusive price ranges require both bounds', async () => {
  for (const quote of ['from 1250 to 1700', '₹1,250–₹1,700', 'between 1250 and 1700']) {
    const low = term('price', '1250', 'gte', quote);
    const msg = 'shirts ' + quote;
    const q = await parse(msg, plan(shirts, low, term('price', '1700', 'lte', quote)));
    assert.deepEqual(q.unresolved, [], msg);
    const prices = search(q, undefined, Infinity).results.map((r) => r.price);
    assert.equal(Math.min(...prices), 1250);
    assert.equal(Math.max(...prices), 1700);
    assert.equal(search(await parse(msg, plan(shirts, low))).status, 'clarify');
  }
});
test('waist and inseam labels must agree with their individual numbers', async () => {
  for (const [category, waist, inseam] of [
    ['pants', '32 waist', '30 length'],
    ['trousers', 'W32', 'L30'],
  ]) {
    const msg = ['navy', category, waist, inseam].join(' ');
    const q = await parse(
      msg,
      plan(
        { ...term('category', category), catalogCategory: 'Trousers' },
        term('color', 'navy'),
        term('waist', '32', 'anyOf', waist),
        term('inseam', '30', 'anyOf', inseam),
      ),
    );
    assert.deepEqual(q.unresolved, []);
    assert.ok(search(q, undefined, Infinity).results.some((v) => v.sku === 'AF-TR-NAV-32-30-496'));
  }
  const wrong = await parse(
    'trousers W32 L30',
    plan(
      term('category', 'trousers'),
      term('inseam', '32', 'anyOf', 'W32'),
      term('waist', '30', 'anyOf', 'L30'),
    ),
  );
  assert.equal(search(wrong).status, 'clarify');
});
test('hyphenated colors and trailing exclusions preserve the sparse variant', async () => {
  const q = await parse('white nahi, off-white chanderi kurta XXL chahiye', {
    ...plan(
      term('color', 'off-white'),
      term('material', 'chanderi'),
      term('category', 'kurta'),
      term('size', 'XXL'),
      term('color', 'white', 'noneOf', 'white nahi'),
    ),
    framing: ['chahiye'],
  });
  assert.ok(search(q, undefined, Infinity).results.some((x) => x.sku === 'GEN-8470'));
});
test('a price preference supplied only in signals stays soft', async () => {
  const q = await parse('white shirt but not the expensive ones', {
    ...plan(term('color', 'white'), term('category', 'shirt')),
    signals: [
      {
        preference: 'not the expensive ones',
        field: 'price',
        prefer: ['lower'],
        avoid: ['higher'],
      },
    ],
  });
  assert.equal(search(q).total, 23);
});
test('inherited sort evidence belongs to the old turn and survives edits', async () => {
  const base: Query = {
    ...plan(term('category', 'trousers')),
    sort: 'price_asc',
    sortQuote: 'cheapest',
  };
  const updated = await parse(
    'actually in waist 30',
    {
      ...base,
      hard: [term('waist', '30', 'anyOf', 'waist 30')],
      followUp: true,
      framing: ['actually'],
    },
    base,
  );
  assert.equal(search(updated).total, 20);
  const last = { data: { status: 'matched', query: updated } };
  assert.equal(previousSearch([last, { data: { status: 'clarify' } }]), updated);
  assert.equal(previousSearch([last, { data: { status: 'answered' } }]), undefined);
  const beige = await parse(
    'any in beige',
    { ...plan(term('color', 'beige')), followUp: true, framing: ['any in'] },
    updated,
  );
  assert.equal(search(beige).total, 7);
  assert.equal(beige.sort, 'price_asc');
});

test('explicit model uncertainty is never cleared by matching a price or a preference', async () => {
  const q = await parse('shirts under ₹1,300', {
    ...plan(shirts, term('price', '1300', 'lt', 'under ₹1,300')),
    unresolved: ['which currency'],
  });
  assert.equal(search(q).status, 'clarify');
});

test('unknown category terms need model evidence and exact categories always win', () => {
  const leaves = new Map([
    ['trousers', 'Trousers'],
    ['coats', 'Coats'],
  ]);
  assert.equal(category('pants', leaves), 'pants');
  /**
   * Resolve a raw category with a suggested label against a controlled leaf map. This isolates
   * model suggestions from the full catalog vocabulary.
   *
   * @example
   * Input: resolve("overcoat", "Coats") before adding Overcoats
   * Output: The term becomes "Coats" while the quote remains "overcoat".
   *
   * @example
   * Input: resolve("overcoat", "Jackets") when Jackets is missing
   * Output: A plan with unresolved: ["overcoat"].
   */
  const resolve = (raw: string, label: string) =>
    resolveCategories(plan({ ...term('category', raw), catalogCategory: label }), {
      ...catalog,
      leaves,
    });
  assert.deepEqual(resolve('overcoat', 'Coats').hard[0].terms, ['Coats']);
  assert.equal(resolve('overcoat', 'Coats').hard[0].quote, 'overcoat');
  assert.deepEqual(resolve('overcoat', 'Jackets').unresolved, ['overcoat']);
  leaves.set('overcoats', 'Overcoats');
  assert.deepEqual(resolve('overcoat', 'Coats').hard[0].terms, ['overcoat']);
});
test('spelling fallback works across fields without merging catalog distinctions', () => {
  const values = new Set(['ice blue']);
  assert.equal(observedKey('finish', 'ice-blue', values), 'ice blue');
  assert.equal(observedKey('color', 'ice-blue', values), 'ice blue');
  values.add('ice-blue');
  assert.equal(observedKey('color', 'ice-blue', values), 'ice-blue');
  assert.equal(observedKey('color', 'ice blue', values), 'ice blue');
  assert.equal(observedKey('color', 'ice‑blue', values), 'ice‑blue');
  assert.equal(observedKey('code', 'abc-20', new Set(['abc 20'])), 'abc-20');
});
