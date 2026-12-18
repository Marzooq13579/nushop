import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.ts';
import { parseQuery } from '../src/services/query.ts';
import { answerHelp } from '../src/services/help.ts';
import { search } from '../src/services/search.ts';
import { plan, term } from './helpers.ts';

test('ADC transport loads node-fetch offline', async () => {
  const { default: fetchImpl } = await import('node-fetch');
  assert.equal(await (await fetchImpl('data:text/plain,ok')).text(), 'ok');
});
test('input errors and failed Gemini responses are not empty searches', async () => {
  const body = { message: 'shirts' };
  await assert.rejects(
    parseQuery({ message: ' ' }, async () => plan()),
    { status: 400 },
  );
  await assert.rejects(
    parseQuery(body, async () => ({ response: '{}' })),
    { status: 502 },
  );
  await assert.rejects(
    parseQuery(body, async () => {
      throw Error();
    }),
    { status: 503 },
  );
});
test('preserve the distinction between omitted, substituted and unavailable', async () => {
  for (const value of [null, 'navy', 'purple']) {
    const q = plan(term('category', 'shirt'), term('size', 'large'));
    if (value) q.hard.push(term('color', value));
    const result = search(await parseQuery({ message: 'purple shirt in large' }, async () => q));
    assert.equal(result.status, value === 'purple' ? 'empty' : 'clarify');
  }
});
test('literal bounds take precedence over model operator', async () => {
  for (const word of ['under', 'up to']) {
    const q = plan(term('category', 'shirts'), term('price', '1,500', 'gte', word + ' ₹1,500'));
    const checked = await parseQuery({ message: 'shirts ' + word + ' ₹1,500' }, async () => q);
    assert.equal(checked.hard[1].op, word === 'under' ? 'lt' : 'lte');
    assert.deepEqual(checked.unresolved, []);
  }
});
test('broad wedding search ranks on evidence without a mandatory category', async () => {
  const message = 'Something for a wedding, not too flashy';
  const q = await parseQuery({ message }, async () => ({
    ...plan(),
    preferences: ['wedding', 'not too flashy'],
  }));
  assert.equal(search(q).status, 'matched');
});
test('current policy answers, citation anchors and abstentions', () => {
  const result = answerHelp('How long do I have to return something?', {
    parts: [
      {
        question: 'How long do I have to return something?',
        sources: [{ key: 'HC-014|Returning for a refund', quote: 'Returns are accepted' }],
      },
    ],
  });
  assert.match(result.message, /10 days/);
  assert.equal(result.citations[0].version, 3);
  assert.match(result.citations[0].url, /#returning-for-a-refund$/);
  assert.match(
    answerHelp('Can I exchange sizes and is pickup free?', {
      parts: [
        {
          question: 'Can I exchange sizes and is pickup free?',
          sources: [{ key: 'HC-014|Exchanging for a different size', quote: 'Pickup is free.' }],
        },
      ],
    }).message,
    /Pickup is free/,
  );
  assert.equal(answerHelp('Where is my order?').status, 'abstained');
  assert.equal(answerHelp('Do you ship to Nepal?').status, 'abstained');
});
test('Express endpoints share validation and extraction', async (t) => {
  const server = createApp(async () =>
    plan(term('size', 'Large'), term('category', 'shirt')),
  ).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const a = server.address();
  assert.ok(a && typeof a === 'object');
  /**
   * Send a JSON request to the test server on its assigned port. Return the raw fetch response
   * so tests can inspect both status and body.
   *
   * @example
   * Input: post("parse", " ")
   * Output: Promise resolving to an HTTP 400 response.
   *
   * @example
   * Input: post("search", "large shirt")
   * Output: HTTP success with matching size L offers in the fixture.
   */
  const post = (route: string, message: string) =>
    fetch('http://127.0.0.1:' + a.port + '/api/v1/query/' + route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }),
    });
  assert.equal((await post('parse', ' ')).status, 400);
  assert.equal((await (await post('parse', 'large shirt')).json()).hard.length, 2);
  const r = await (await post('search', 'large shirt')).json();
  assert.ok(r.total > 0);
  assert.equal(r.results[0].size, 'L');
});

test('explicit occasion clause stays mandatory', async () => {
  const q = await parseQuery({ message: 'wedding only, not too flashy' }, async () => ({
    ...plan(term('occasion', 'wedding')),
    preferences: ['not too flashy'],
  }));
  assert.equal(q.hard.length, 1);
  assert.equal(search(q).total, 28);
});
test('ambiguous paired alternatives require clarification', async () => {
  const q = await parseQuery({ message: 'navy L or black XL' }, async () =>
    plan(
      { ...term('color', 'navy'), terms: ['navy', 'black'], quote: 'navy L or black XL' },
      { ...term('size', 'L'), terms: ['L', 'XL'], quote: 'navy L or black XL' },
    ),
  );
  assert.equal(search(q).status, 'clarify');
});
