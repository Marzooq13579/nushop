import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { buildSync } from 'esbuild';
import { parseConfig, respond } from '../src/services/response.ts';
import { plan, term } from './helpers.ts';
import { productPage } from '../client/pages.ts';
import type { Query } from '../src/schemas/query.ts';

const defaults = parseConfig('{}');
const product = plan(term('category', 'shirt'));
const question = 'Can I return it?';
const help: Query = {
  ...plan(),
  intent: 'help',
  message: question,
  support: {
    parts: [
      {
        question,
        sources: [{ key: 'HC-014|Returning for a refund', quote: 'Returns are accepted' }],
      },
    ],
  },
};

test('YAML supports comments, quoted scalars, defaults and strict validation', () => {
  assert.deepEqual(parseConfig("language: 'hi' # Hindi\nshow_reasoning: false"), {
    ...defaults,
    language: 'hi',
    show_reasoning: false,
  });
  for (const bad of [
    'max_results: 0',
    'max_results: 1.2',
    'currency: USD',
    'language: xyz',
    'persona: robot',
    'verbosity: long',
    'show_reasoning: 0',
    'unknown: 1',
    'language: en\nlanguage: hi',
  ])
    assert.throws(() => parseConfig(bad));
});

test('18 presentation combinations preserve ordered offers, policy evidence and abstentions', () => {
  const reference = respond(product, true, defaults);
  assert.ok(reference.total > 5);
  const texts = new Set();
  for (const language of ['en', 'hi', 'hinglish'] as const)
    for (const persona of ['warm_helpful', 'brisk_minimal'] as const)
      for (const verbosity of ['terse', 'normal', 'detailed'] as const) {
        const settings = { ...defaults, language, persona, verbosity };
        const reply = respond(product, true, settings);
        texts.add(reply.summary);
        assert.deepEqual(reply.results, reference.results);
        assert.deepEqual(reply.query, reference.query);
        assert.equal(reply.total, reference.total);
        const policy = respond(help, false, settings);
        assert.equal(policy.status, 'answered');
        assert.deepEqual(policy.passages, respond(help, false, defaults).passages);
        assert.match(policy.message, /10 days/);
        assert.match(policy.message, /#returning-for-a-refund/);
        const missing = respond({ ...help, support: undefined }, false, settings);
        assert.equal(missing.status, 'abstained');
        assert.ok(missing.contact);
        for (const q of [
          plan(term('color', 'impossible-color')),
          plan(),
          { ...plan(), intent: 'out_of_scope' as const },
          plan(term('unknownField', 'xyz')),
        ])
          assert.ok(respond(q, false, settings).summary);
      }
  assert.equal(texts.size, 18);
});

test('max_results limits CLI offers and UI pages without changing matches', () => {
  const all = respond(product, true, defaults);
  for (const size of [1, 2, 5]) {
    const settings = { ...defaults, max_results: size };
    assert.equal(respond(product, false, settings).results.length, size);
    const grouped = respond(product, true, settings);
    assert.deepEqual(grouped.results, all.results);
    assert.deepEqual(
      productPage(grouped.results, 1, false, size).items,
      all.results.slice(size, size * 2),
    );
  }
});

test('React renders Hindi, toggles chips, and preserves citations and contact links', () => {
  const contents =
    readFileSync('client/app.jsx', 'utf8').split('createRoot(document')[0] +
    "import {renderToStaticMarkup} from 'react-dom/server'; export const render=data=>renderToStaticMarkup(<><Chips data={data}/><Answer data={data}/></>)";
  const bundle = buildSync({
    stdin: { contents, loader: 'jsx', resolveDir: process.cwd() + '/client' },
    write: false,
    platform: 'node',
    bundle: true,
    packages: 'external',
    format: 'cjs',
    loader: { '.css': 'empty' },
  });
  const mod = { exports: {} as { render: (data: ReturnType<typeof respond>) => string } };
  new Function('module', 'require', bundle.outputFiles[0].text)(
    mod,
    createRequire(import.meta.url),
  );
  /**
   * Render the actual grouped response as Hindi HTML with one product per page. This verifies
   * that display settings reach the React components.
   *
   * Flow: Call respond with fixture settings and pass the result to the test renderer. The
   * optional flag controls whether interpretation chips appear.
   *
   * @example
   * Input: render(product)
   * Output: HTML without the chips container.
   *
   * @example
   * Input: render(product, true)
   * Output: HTML containing the chips container.
   */
  const render = (q: Query, show_reasoning = false) =>
    mod.exports.render(
      respond(q, true, { ...defaults, language: 'hi', show_reasoning, max_results: 1 }),
    );
  assert.match(render(product), /अच्छी खबर/);
  assert.doesNotMatch(render(product), /class="chips/);
  assert.match(render(product, true), /class="chips/);
  assert.match(render(help), /#returning-for-a-refund/);
  assert.match(render({ ...help, support: undefined }), /सहायता टीम/);
});
