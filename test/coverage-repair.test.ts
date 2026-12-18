import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createExtractor } from '../src/providers/gemini.ts';
import { parseQuery } from '../src/services/query.ts';
import { search } from '../src/services/search.ts';
import { plan, term } from './helpers.ts';
import type { Query } from '../src/schemas/query.ts';

/**
 * Exercise coverage checks with controlled provider output. Assert that a second call happens
 * only when the fixture expects repair.
 *
 * Flow: Return the draft on the first call, check the message and missed terms on a repair,
 * then parse and search with the full result set.
 *
 * @example
 * Input: Chanderi kurta under ₹1,300 with a draft missing the category
 * Output: Resolves to seven matches after local category recovery.
 *
 * @example
 * Input: Shirts from 1250 to 1700 with both endpoints supplied
 * Output: Resolves to matching rows starting at price 1250.
 */
async function simulate(message: string, draft: Query, repair?: Query) {
  let calls = 0;
  const extract = createExtractor({ GEMINI_API_KEY: 'fixture' }, () => async (request) => {
    calls++;
    if (calls === 1) return { text: JSON.stringify(draft) };
    const body = JSON.parse(String(request.contents));
    assert.equal(body.message, message);
    assert.ok(body.unaccounted.length);
    return { text: JSON.stringify(repair) };
  });
  const query = await parseQuery({ message }, extract);
  assert.equal(calls, repair ? 2 : 1);
  return search(query, undefined, Infinity);
}
const shirt = term('category', 'shirts');
test('literal category recovery does not depend on garment-specific mappings', async () => {
  const r = await simulate(
    'Chanderi kurta under ₹1,300',
    plan(term('material', 'Chanderi'), term('price', '1300', 'lt', 'under ₹1,300')),
  );
  assert.equal(r.total, 7);
  assert.ok(r.results.every((x) => x.category === 'Kurtas' && x.price < 1300));
  const b = await simulate('1500 se kam shirts dikhao', {
    ...plan(term('price', '1500', 'lt', '1500 se kam')),
    framing: ['dikhao'],
  });
  assert.ok(b.total > 0 && b.results.every((x) => x.category === 'Shirts' && x.price < 1500));
});
test('preserve separate range endpoints, currency and negative filters', async () => {
  const r = await simulate(
    'shirts from 1250 to 1700',
    plan(shirt, term('price', '1250', 'gte'), term('price', '1700', 'lte')),
  );
  assert.equal(r.results[0].price, 1250);
  assert.equal(r.results.at(-1)?.price, 1700);
  assert.equal(
    (
      await simulate(
        'dresses below 1 rupee',
        plan(term('category', 'dresses'), term('price', '1', 'lt', 'below 1 rupee', 'rupee')),
      )
    ).status,
    'empty',
  );
  const filtered = await simulate('no white shirts please', {
    ...plan(term('color', 'white', 'noneOf', 'no white shirts')),
    preferences: ['no white shirts'],
    followUp: true,
  });
  assert.ok(
    filtered.total > 0 &&
      filtered.results.every((x) => x.color !== 'White' && x.category === 'Shirts'),
  );
});
test('sort evidence survives repeated preferences and values shared with rise', async () => {
  for (const [msg, quote, sort] of [
    ['cheapest trousers first', 'cheapest', 'price_asc'],
    ['trousers low to high', 'low to high', 'price_asc'],
    ['dresses price high to low', 'price high to low', 'price_desc'],
    ['saste se mehenge trousers', 'saste se mehenge', 'price_asc'],
  ] as const) {
    const category = msg.includes('dresses') ? 'dresses' : 'trousers';
    const r = await simulate(msg, {
      ...plan(term('category', category)),
      sortQuote: quote,
      sort,
      preferences: [quote],
    });
    assert.ok(r.total > 1, msg);
    const prices = r.results.map((v) => v.price);
    assert.deepEqual(
      prices,
      prices.toSorted((a, b) => (sort === 'price_desc' ? b - a : a - b)),
    );
  }
});
test('one model repair can account for a missed exclusion or request wording', async () => {
  const base = plan(
    term('color', 'off white'),
    term('material', 'chanderi'),
    term('category', 'kurta'),
    term('size', 'XXL'),
  );
  const draft = { ...base, framing: ['chahiye'] };
  const r = await simulate('white nahi, off white chanderi kurta XXL chahiye', draft, {
    ...draft,
    hard: [...draft.hard, term('color', 'white', 'noneOf', 'white nahi')],
  });
  assert.ok(r.results.some((v) => v.sku === 'GEN-8470'));
  const budget = plan(term('price', '1250', 'lte', '1250 tak'), term('category', 'shirt'));
  const s = await simulate('1250 tak shirt dikhao', budget, { ...budget, framing: ['dikhao'] });
  assert.ok(s.total && s.results.every((v) => v.price <= 1250));
  const except = plan(shirt, term('color', 'white', 'noneOf'));
  const t = await simulate('shirts, white mat dikhana', except, {
    ...except,
    framing: ['dikhana'],
  });
  assert.ok(t.total && t.results.every((v) => v.color !== 'White'));
});
test('reject repairs that weaken constraints or fail to account for words', async () => {
  const draft = plan(shirt, term('color', 'navy'));
  const msg = 'navy shirts dikhao';
  const weakened = { ...plan(shirt), preferences: ['navy'], framing: ['dikhao'] };
  assert.equal((await simulate(msg, draft, weakened)).status, 'clarify');
  assert.equal((await simulate(msg, draft, draft)).status, 'clarify');
  assert.equal((await simulate(msg, { ...draft, unresolved: ['dikhao'] })).status, 'clarify');
});
