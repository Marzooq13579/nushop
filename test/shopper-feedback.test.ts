import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plan, term } from './helpers.ts';
import { parseQuery } from '../src/services/query.ts';
import { search } from '../src/services/search.ts';
import { createExtractor } from '../src/providers/gemini.ts';

test('a standalone description retains repeated filters and excludes the sold-out combination', async () => {
  const shared = [term('material', 'Chanderi'), term('category', 'kurta'), term('size', 'XXL')];
  const previous = plan(
    ...shared,
    term('color', 'Off White'),
    term('price', '1200', 'lt', 'under 1200'),
  );
  const message = 'Teal Chanderi kurta in XXL under ₹1300.';
  const q = await parseQuery({ message, previous }, async () =>
    plan(term('color', 'Teal'), ...shared, term('price', '1300', 'lt', 'under ₹1300')),
  );
  const result = search(q);
  assert.equal(result.status, 'empty');
  assert.equal(result.total, 0);
  assert.equal(q.hard.length, 5);
  assert.ok(result.alternatives.length);
});
test('Hinglish price evidence works with full and partial quotes, preserving strict bounds', async () => {
  const message = 'Mujhe XL size mein khadi kurta chahiye, 1000 rupaye se kam mein.';
  for (const quote of ['1000 rupaye se kam mein', '1000 rupaye se kam', '1000']) {
    const q = await parseQuery({ message }, async () => ({
      ...plan(
        term('size', 'XL', 'anyOf', 'XL size'),
        term('material', 'khadi'),
        term('category', 'kurta'),
        term('price', '1000', 'lte', quote, 'rupaye'),
      ),
      framing: ['Mujhe', 'mein', 'chahiye'],
    }));
    assert.deepEqual(q.unresolved, []);
    assert.equal(q.hard.at(-1)?.op, 'lt');
    assert.deepEqual(
      search(q).results.map((v) => v.sku),
      ['GEN-5260'],
    );
  }
});
test('a fresh Hinglish request after an empty search works even with missing framing', async () => {
  const previous = plan(
    term('color', 'Teal'),
    term('material', 'Chanderi'),
    term('category', 'kurta'),
    term('size', 'XXL'),
    term('price', '1300', 'lt', 'under ₹1300'),
  );
  const message = 'Mujhe XL size mein khadi kurta chahiye, 1000 rupaye se kam mein.';
  /**
   * Build a fresh plan for each Hinglish framing variant so mutations during verification
   * cannot leak into the next case.
   *
   * @example
   * Input: draft() before testing explicit framing
   * Output: A plan containing XL, khadi, kurta and a strict 1000 price cap.
   *
   * @example
   * Input: draft() after verifying the first plan
   * Output: A new object with the original four clauses and the full postposed price quote.
   */
  const draft = () =>
    plan(
      term('size', 'XL', 'anyOf', 'XL size'),
      term('material', 'khadi'),
      term('category', 'kurta'),
      term('price', '1000', 'lt', '1000 rupaye se kam mein'),
    );
  for (const framing of [['Mujhe', 'mein'], []]) {
    const q = await parseQuery({ message, previous }, async () => ({ ...draft(), framing }));
    assert.deepEqual(q.unresolved, []);
    assert.deepEqual(
      search(q).results.map((v) => [v.sku, v.price, v.stock]),
      [['GEN-5260', 900, 4]],
    );
  }
  for (const extra of ['nahi', 'without embroidery', 'blue']) {
    const q = await parseQuery({ message: message + ' ' + extra, previous }, async () => draft());
    assert.equal(search(q).status, 'clarify');
  }
});
test('price suffix cannot swallow an extra constraint or reverse an inclusive limit', async () => {
  for (const [phrase, expected] of [
    ['900 rupaye tak', 'lte'],
    ['900 rupees or less', 'lte'],
    ['900 rupaye se zyada', 'gt'],
    ['900 रुपये से कम', 'lt'],
  ]) {
    /**
     * Build the same proposed less-than clause around each price phrase. The test checks that
     * verification recovers the actual comparison from the words.
     *
     * @example
     * Input: draft() with phrase "900 rupaye tak"
     * Output: Proposed lt clause quoting "900 rupaye tak". Verification should change it to
     * lte.
     *
     * @example
     * Input: draft() with phrase "900 rupaye se zyada"
     * Output: Proposed lt clause quoting the second phrase. Verification should change it to
     * gt.
     */
    const draft = () => plan(term('category', 'shirts'), term('price', '900', 'lt', phrase));
    const message = 'shirts ' + phrase;
    const q = await parseQuery({ message }, async () => draft());
    assert.deepEqual(q.unresolved, []);
    assert.equal(q.hard[1].op, expected);
    assert.equal(
      search(await parseQuery({ message: message + ' without stripes' }, async () => draft()))
        .status,
      'clarify',
    );
  }
});
test('explicit restrictions support a negative policy answer while missing policies abstain', async () => {
  for (const [message, supported] of [
    ['Can I use two discount coupons together with my bank offer?', true],
    ['Does NuShop provide free gift wrapping and handwritten birthday cards?', false],
  ] as const) {
    const replies = [
      { ...plan(), intent: 'help' },
      {
        parts: supported
          ? [
              {
                question: message,
                sources: [{ key: 'HC-010|Using a coupon', quote: 'One coupon per order' }],
              },
            ]
          : [],
      },
    ];
    const extractor = createExtractor(
      { GEMINI_API_KEY: 'fixture', HELP_RETRIEVAL_MODE: 'full' },
      () => async () => ({ text: JSON.stringify(replies.shift()) }),
    );
    const r = search(await parseQuery({ message }, extractor));
    assert.equal(r.status, supported ? 'answered' : 'abstained');
    if (supported) assert.match(r.message ?? '', /Coupons do not stack with bank offers/);
  }
});
