import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plan, term } from './helpers.ts';
import { parseQuery } from '../src/services/query.ts';
import { search } from '../src/services/search.ts';
import { answerHelp } from '../src/services/help.ts';
test('price cannot bind to inventory', async () => {
  const q = await parseQuery({ message: 'shirts under 1500' }, async () =>
    plan(term('category', 'shirts'), term('stock', '1500', 'lt', 'under 1500')),
  );
  assert.equal(search(q).status, 'clarify');
});
test('compound and specific policy questions', () => {
  for (const question of [
    'How do I return a damaged item?',
    'Is delivery free and can I exchange sizes?',
  ])
    assert.equal(
      answerHelp(question, {
        parts: [
          {
            question,
            sources: question.startsWith('How')
              ? [
                  { key: 'HC-007|What to do', quote: 'Raise a claim' },
                  { key: 'HC-007|What happens next', quote: 'We ship a replacement' },
                ]
              : [
                  { key: 'HC-001|When delivery is free', quote: 'Delivery is' },
                  { key: 'HC-014|Exchanging for a different size', quote: 'Pickup is free.' },
                ],
          },
        ],
      }).citations.length,
      2,
    );
});

test('an explicit rupee symbol supports INR from the extractor', async () => {
  const message = 'Navy shirt in L under ₹1500';
  const q = await parseQuery({ message }, async () =>
    plan(
      term('color', 'Navy'),
      term('category', 'shirt'),
      term('size', 'L'),
      term('price', '1500', 'lt', 'under ₹1500', 'INR'),
    ),
  );
  assert.deepEqual(q.unresolved, []);
  assert.equal(search(q).status, 'empty');
});
test('occasion and style preferences retain the requested garment', async () => {
  const q = await parseQuery({ message: 'wedding fancy dress' }, async () => ({
    ...plan(term('category', 'dress')),
    preferences: ['wedding', 'fancy'],
  }));
  const r = search(q);
  assert.equal(r.status, 'matched');
  assert.equal(r.total, 79);
  assert.ok(r.results.every((x) => x.category === 'Dresses'));
});
