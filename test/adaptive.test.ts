import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createExtractor } from '../src/providers/gemini.ts';
import { search } from '../src/services/search.ts';
import { parseQuery } from '../src/services/query.ts';
import { answerHelp, buildSections } from '../src/services/help.ts';
import { ingest } from '../src/catalog/index.ts';
import { plan, term } from './helpers.ts';

test('new help article needs only current metadata and a supporting quote', () => {
  const index = buildSections([
    [
      '---',
      'article_id: HC-9999',
      'title: Repairs',
      'version: 2',
      'status: current',
      'url: https://nushop.in/help/repairs',
      '---',
      '## Zip repairs',
      'Bring the original zip to a branch.',
    ].join('\n'),
  ]);
  const question = 'Can you repair my zip?';
  const source = { key: 'HC-9999|Zip repairs', quote: 'Bring the original zip' };
  const r = answerHelp(question, { parts: [{ question, sources: [source] }] }, index);
  assert.equal(r.citations[0]?.url, 'https://nushop.in/help/repairs#zip-repairs');
  assert.equal(r.citations[0]?.version, 2);
  for (const invalid of [
    { ...source, quote: 'Free repairs' },
    { ...source, key: 'HC-009|' },
  ]) {
    assert.equal(
      answerHelp(question, { parts: [{ question, sources: [invalid] }] }, index).status,
      'abstained',
    );
  }
  const extra = 'And is it free?';
  for (const parts of [
    [{ question, sources: [source] }],
    [
      { question, sources: [source] },
      { question: extra, sources: [] },
    ],
  ]) {
    assert.equal(answerHelp(question + ' ' + extra, { parts }, index).status, 'abstained');
  }
});
test('help selection receives only current sections and local rendering uses the real source', async () => {
  const message = 'How many days can I keep it before returning it?';
  let calls = 0;
  const extract = createExtractor({ GEMINI_API_KEY: 'fixture' }, () => async (request) => {
    calls++;
    if (calls === 1) return { text: JSON.stringify({ ...plan(), intent: 'help' }) };
    const payload = JSON.parse(String(request.contents));
    assert.equal(payload.message, message);
    assert.ok(!payload.sections.some((s: { key: string }) => s.key.startsWith('HC-009|')));
    const row = payload.sections.find((s: { text: string }) =>
      s.text.includes('Returns are accepted'),
    );
    return {
      text: JSON.stringify({
        parts: [{ question: message, sources: [{ key: row.key, quote: 'Returns are accepted' }] }],
      }),
    };
  });
  const result = search(await parseQuery({ message }, extract));
  assert.equal(calls, 2);
  assert.equal(result.status, 'answered');
  assert.match(result.message ?? '', /10 days/);
});
test('a scoped refinement changes just its field and preserves other limits and exclusions', async () => {
  const previous = {
    ...plan(
      term('category', 'coats'),
      term('lining', 'fleece'),
      term('price', '800', 'gte'),
      term('price', '1500', 'lt'),
      term('color', 'red', 'noneOf'),
    ),
    sort: 'price_asc' as const,
    sortQuote: 'cheapest',
    message: 'old text should stay local',
  };
  let calls = 0;
  const extract = createExtractor({ GEMINI_API_KEY: 'fixture' }, () => async (request) => {
    calls++;
    const input = JSON.parse(String(request.contents));
    assert.equal(input.previous.message, undefined);
    assert.equal(input.previous.hard.length, 5);
    return {
      text: JSON.stringify({
        ...plan(term('lining', 'silk')),
        framing: ['switch to'],
        followUp: true,
      }),
    };
  });
  const r = await parseQuery({ message: 'switch to silk', previous }, extract);
  assert.equal(calls, 1);
  assert.deepEqual(r.unresolved, []);
  assert.equal(r.hard.length, 5);
  assert.deepEqual(r.hard.find((c) => c.field === 'lining')?.terms, ['silk']);
  assert.equal(r.sort, 'price_asc');
  const price = await parseQuery({ message: 'under 1100', previous: r }, async () => ({
    ...plan(term('price', '1100', 'lt', 'under 1100')),
    followUp: true,
  }));
  assert.deepEqual(
    price.hard.filter((c) => c.field === 'price').map((c) => c.terms[0]),
    ['800', '1100'],
  );
  const reset = await parseQuery({ message: 'shirts', previous: price }, async () =>
    plan(term('category', 'shirts')),
  );
  assert.equal(reset.hard.length, 1);
});
test('soft suggestions work on newly observed fields and never change eligibility', () => {
  const index = ingest(
    ['satin', 'matte'].map((finish, i) => ({
      product_id: 'item' + i,
      title: 'Case',
      category_path: ['Cases'],
      attributes: { finish },
      variants: [{ sku: 'a', price: 10 + i, stock: 1 }],
    })),
  );
  const q = {
    ...plan(term('category', 'cases')),
    preferences: ['low glare'],
    signals: [{ preference: 'low glare', field: 'finish', prefer: ['matte'], avoid: [] }],
  };
  const r = search(q, index);
  assert.equal(r.total, 2);
  assert.equal(r.results[0].productId, 'item1');
  q.signals[0].prefer = ['invented'];
  assert.equal(search(q, index).results[0].productId, 'item0');
});
