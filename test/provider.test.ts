import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createExtractor } from '../src/providers/gemini.ts';
import { parseQuery } from '../src/services/query.ts';
import { plan, term } from './helpers.ts';
import { conversationRules } from '../src/prompts/query.ts';
import { search } from '../src/services/search.ts';

test('only usable search context enables the conversation rules and only edits inherit filters', async () => {
  const previous = plan(term('category', 'shirt'), term('color', 'white'));
  const responses = [
    plan(term('category', 'shirt')),
    { ...plan(), followUp: true, preferences: ['wedding', 'not too flashy'] },
    { ...plan(term('size', 'XL')), followUp: true, framing: ['is this available'] },
    { ...plan(term('size', 'XL')), followUp: true, framing: ['instead'] },
  ];
  const extract = createExtractor({ GEMINI_API_KEY: 'fixture' }, () => async (request) => {
    assert.equal(
      String(request.config?.systemInstruction).includes(conversationRules),
      responses.length !== 4,
    );
    return { text: JSON.stringify(responses.shift()) };
  });
  await parseQuery({ message: 'shirt' }, extract);
  /**
   * Replay one scripted message against the same prior white-shirt plan. Responses are consumed
   * in order so a fresh goal and a size edit can be compared.
   *
   * @example
   * Input: ask("something for a wedding, not too flashy") at the wedding step
   * Output: Resolves to a plan with no inherited hard filters.
   *
   * @example
   * Input: ask("is this available in XL") at the availability step
   * Output: Resolves to a plan retaining white shirts and adding XL.
   */
  const ask = (message: string) => parseQuery({ message, previous }, extract);
  const fresh = await ask('something for a wedding, not too flashy');
  assert.deepEqual(fresh.hard, []);
  assert.equal(search(fresh).total, 436);
  const available = search(await ask('is this available in XL'));
  assert.equal(available.total, 3);
  assert.deepEqual(available.results.map((r) => r.sku).sort(), [
    'LC-SH-WHI-XL-405',
    'NE-SH-WHI-XL-531',
    'SU-SH-WHI-XL-625',
  ]);
  const edit = await ask('show me XL instead');
  assert.deepEqual(
    edit.hard.map((c) => c.field),
    ['category', 'color', 'size'],
  );
  assert.equal(search(edit).total, 3);
});
for (const vertex of [true, false]) {
  test('one Gemini request with ' + (vertex ? 'ADC' : 'API key'), async () => {
    const env = { GOOGLE_CLOUD_PROJECT: 'fixture', GEMINI_API_KEY: vertex ? '' : 'fake' };
    let calls = 0;
    const extract = createExtractor(env, (options) => {
      assert.equal(options.vertexai, vertex);
      assert.equal(options.apiKey, vertex ? undefined : 'fake');
      assert.equal(options.project, vertex ? 'fixture' : undefined);
      assert.equal(options.httpOptions?.retryOptions?.attempts, 1);
      return async (request) => {
        calls++;
        assert.equal(request.contents, 'shirts');
        assert.ok(request.config?.abortSignal);
        assert.ok(request.config?.responseJsonSchema);
        assert.doesNotMatch(String(request.config?.systemInstruction), /P-01001|P-04131|P-04156/);
        return { text: JSON.stringify(plan(term('category', 'shirts'))) };
      };
    });
    assert.deepEqual((await parseQuery({ message: 'shirts' }, extract)).unresolved, []);
    assert.equal(calls, 1);
  });
}
test('Default to 3.5 Flash-Lite with MINIMAL and use LOW for Flash', async () => {
  for (const [model, level] of [
    ['', 'MINIMAL'],
    ['gemini-3.8-flash', 'LOW'],
    ['gemini-3.7-flash', 'LOW'],
    ['gemini-3.1-flash-lite', 'MINIMAL'],
  ]) {
    const extract = createExtractor(
      { GEMINI_API_KEY: 'fixture', GEMINI_MODEL: model },
      () => async (request) => {
        assert.equal(request.model, model || 'gemini-3.5-flash-lite');
        assert.equal(request.config?.thinkingConfig?.thinkingLevel, level);
        return { text: JSON.stringify(plan(term('category', 'shirts'))) };
      },
    );
    await extract('shirts');
  }
});
/**
 * Create a fake model transport and expose its call history. Tests can inspect which model and
 * thinking level were selected without using credentials.
 *
 * Flow: Consume responses in order, record each request, throw scripted errors or serialize the
 * supplied draft, then return the extractor and shared log.
 *
 * @example
 * Input: scriptedProvider([validPlan])
 * Output: An extractor and an initially empty calls array. A valid first request records one
 * call.
 *
 * @example
 * Input: scriptedProvider([new Error("offline")])
 * Output: The returned extractor rejects on its first request and records the attempted model.
 */
function scriptedProvider(responses: unknown[]) {
  const calls: string[] = [];
  const extract = createExtractor({ GEMINI_API_KEY: 'fixture' }, () => async (request) => {
    const response = responses[calls.length];
    calls.push(request.model + ' ' + request.config?.thinkingConfig?.thinkingLevel);
    if (response instanceof Error) throw response;
    return { text: typeof response === 'string' ? response : JSON.stringify(response) };
  });
  return { calls, extract };
}
const primary = 'gemini-3.5-flash-lite MINIMAL';
const fallback = 'gemini-3.8-flash LOW';
test('only incomplete evidence triggers one stronger extraction and retains the budget', async () => {
  const initial = plan(term('category', 'shirts'), term('price', '1200', 'lt', 'under 1200'));
  const fixed = plan(...initial.hard, term('color', 'navy'));
  const { calls, extract } = scriptedProvider([initial, fixed]);
  const q = await parseQuery({ message: 'navy shirts under 1200' }, extract);
  assert.deepEqual(calls, [primary, fallback]);
  assert.deepEqual(q.hard, fixed.hard);
  assert.deepEqual(q.unresolved, []);
});
test('broken JSON or schema gets one fallback, never a retry loop', async () => {
  for (const bad of ['{', {}]) {
    const { calls, extract } = scriptedProvider([bad, plan(term('category', 'shirts'))]);
    const q = await parseQuery({ message: 'navy shirts' }, extract);
    assert.deepEqual(calls, [primary, fallback]);
    assert.ok(q.unresolved.includes('navy'));
  }
});
test('an unavailable fallback leaves the original clarification intact', async () => {
  const { calls, extract } = scriptedProvider([plan(term('category', 'shirts')), Error('quota')]);
  const q = await parseQuery({ message: 'navy shirts' }, extract);
  assert.deepEqual(calls, [primary, fallback]);
  assert.ok(q.unresolved.includes('navy'));
});
test('a genuine missing reference or API outage does not trigger a second model', async () => {
  const missing = scriptedProvider([{ ...plan(), reference: 'this' }]);
  await missing.extract('this');
  assert.deepEqual(missing.calls, [primary]);
  const down = scriptedProvider([Error('offline')]);
  await assert.rejects(down.extract('shirts'));
  assert.deepEqual(down.calls, [primary]);
});
test('recheck unsupported quotes against the same help evidence and honor abstentions', async () => {
  const question = 'is delivery free';
  const help = { ...plan(), intent: 'help' };
  /**
   * Wrap a proposed quote in a delivery evidence payload. Varying only the quote isolates
   * whether the validator accepts the source text.
   *
   * @example
   * Input: evidence("free on orders of Rs 999")
   * Output: One part with the delivery key and a valid quote.
   *
   * @example
   * Input: evidence("free on every order")
   * Output: The same evidence shape with an unsupported quote for a negative test.
   */
  const evidence = (quote: string) => ({
    parts: [{ question, sources: [{ key: 'HC-001|When delivery is free', quote }] }],
  });
  const valid = evidence('free on orders of Rs 999');
  const repaired = scriptedProvider([help, evidence('wrong amount'), valid]);
  const result = await parseQuery({ message: question }, repaired.extract);
  assert.deepEqual(repaired.calls, [primary, primary, fallback]);
  assert.deepEqual(result.support, valid);
  const abstain = scriptedProvider([help, { parts: [] }]);
  await abstain.extract(question);
  assert.deepEqual(abstain.calls, [primary, primary]);
});
