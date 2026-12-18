import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { auth } from '../src/providers/gemini.ts';
import { parseQuery } from '../src/services/query.ts';
import { search } from '../src/services/search.ts';
import { catalog, ingest } from '../src/catalog/index.ts';
import { plan, term } from './helpers.ts';
import { answerHelp, buildSections } from '../src/services/help.ts';
test('provider selection, input gate, timeout, malformed JSON and provider errors', async () => {
  assert.deepEqual(auth({ GEMINI_API_KEY: ' abc ', GOOGLE_CLOUD_PROJECT: 'project' }), {
    apiKey: 'abc',
    vertexai: false,
  });
  assert.deepEqual(auth({ GEMINI_API_KEY: ' ', GOOGLE_CLOUD_PROJECT: 'project' }), {
    project: 'project',
    vertexai: true,
    location: 'global',
  });
  assert.throws(() => auth({}));
  let calls = 0;
  for (const message of [' ', 'a'.repeat(2001)])
    await assert.rejects(
      parseQuery({ message }, async () => {
        calls++;
      }),
      { status: 400 },
    );
  assert.equal(calls, 0);
  for (const error of [new SyntaxError(), Error('403 secret'), Error('429 secret')]) {
    await assert.rejects(
      parseQuery({ message: 'shirt' }, async () => {
        throw error;
      }),
      { status: error instanceof SyntaxError ? 502 : 503 },
    );
  }
  let signal: AbortSignal | undefined;
  await assert.rejects(
    parseQuery(
      { message: 'shirt' },
      async (_, s) => {
        signal = s;
        return new Promise(() => {});
      },
      10,
    ),
    { status: 503 },
  );
  assert.ok(signal?.aborted);
  const cli = spawnSync(process.execPath, ['src/cli.ts', 'shirts'], {
    encoding: 'utf8',
    env: { ...process.env, GOOGLE_CLOUD_PROJECT: '', GEMINI_API_KEY: '', GOOGLE_API_KEY: 'secret' },
  });
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /unavailable/);
  assert.doesNotMatch(cli.stderr, /secret/);
});
test('only current unique versions and exact headings supply excerpts', () => {
  const source =
    '---\narticle_id: HC-001\ntitle: Delivery charges\nstatus: current\nurl: https://nushop.in/help/delivery-charges\nversion: 9\n---\n## When delivery is free\nUpdated text';
  /**
   * Test whether candidate policy files can support the exact delivery quote. Rebuild the
   * section index for each fixture to isolate duplicate and obsolete versions.
   *
   * Flow: Call buildSections with the supplied files, then use answerHelp with a fixed
   * question, key and quote.
   *
   * @example
   * Input: check(source, supersededCopy)
   * Output: An answered reply citing version 9.
   *
   * @example
   * Input: check(source, source)
   * Output: An abstention because the current article ID is duplicated.
   */
  const check = (...files: string[]) =>
    answerHelp(
      'Is delivery free?',
      {
        parts: [
          {
            question: 'Is delivery free?',
            sources: [{ key: 'HC-001|When delivery is free', quote: 'Updated text' }],
          },
        ],
      },
      buildSections(files),
    );
  const r = check(source, source.replace('current', 'superseded'));
  assert.equal(r.citations[0].version, 9);
  assert.match(r.message, /Updated text/);
  for (const files of [[source, source], [source.replace('When', 'Where')], ['malformed']])
    assert.equal(check(...files).status, 'abstained');
});
test('sibling axes, blank negatives, unseen options and mixed units', () => {
  const p = {
    product_id: 'x',
    title: 'Coat',
    category_path: [null, 'Shirts'],
    attributes: { size: 'L' },
    variants: [
      {
        sku: '1',
        stock: 1,
        price: 30,
        options: { size: '5XL', color: 'Moon Dust', capacity: 500 },
      },
      { sku: '2', stock: 1, price: 25, options: { color: ' ' } },
    ],
    option_types: [{ name: 'capacity', unit: 'ml' }],
  };
  /**
   * Count offers for a single synthetic catalog clause. Switching neg on uses an exclusion and
   * exercises the missing-evidence rule.
   *
   * @example
   * Input: run("size", "L")
   * Output: 0 for this coat fixture.
   *
   * @example
   * Input: run("color", "blue", true)
   * Output: 1 offer with a verified non-blue colour.
   */
  const run = (field: string, value: string, neg = false) =>
    search(plan(term(field, value, neg ? 'noneOf' : 'anyOf')), ingest([p])).total;
  assert.equal(run('size', 'L'), 0);
  assert.equal(run('color', 'blue', true), 1);
  assert.equal(run('category', 'Men', true), 0);
  assert.equal(run('size', '5XL'), 1);
  assert.equal(run('color', 'Moon Dust'), 1);
  assert.equal(run('color', 'Dust'), 0);
  for (const extra of [{ option_types: [] }, { option_types: [{ name: 'capacity', unit: 'g' }] }]) {
    const idx = ingest([p, { ...p, ...extra, product_id: 'y' }]);
    assert.equal(search(plan(term('capacity', '400', 'gt')), idx).status, 'clarify');
  }
  for (const attributes of [{ seam_sealed: true, 'seam sealed': true }, { seam_sealed: true }]) {
    const idx = ingest([
      { ...p, attributes },
      { ...p, product_id: 'y', attributes: { seam_sealed: 'yes' } },
    ]);
    assert.equal(search(plan(term('seam sealed', 'yes')), idx).status, 'clarify');
  }
});
test('partial and ambiguous title evidence is discarded', () => {
  for (const collision of [false, true]) {
    const data = structuredClone(catalog.products);
    const p = data.find((p) => p.product_id === 'P-03007')!;
    if (collision) data.find((p) => p.attributes.material)!.attributes.material = 'Cotton Straight';
    else {
      p.title = 'Not a Shirt - Navy - L';
      p.category_path = [null];
    }
    const idx = ingest(data);
    assert.ok(!idx.inferred.has(idx.products.find((x) => x.product_id === p.product_id)!));
  }
});
test('valid alternatives, explicit units, bounds and repeated axes', async () => {
  /**
   * Feed a proposed plan into parseQuery and run the corrected result through search. This
   * tests whether shopper wording overrides an inconsistent price operator.
   *
   * @example
   * Input: "shirts under INR 1,500" with a draft using gte
   * Output: Resolves to 74 matching variants.
   *
   * @example
   * Input: "shirts under $1500" with an INR-style numeric draft
   * Output: Resolves to a clarification because the currency is unsupported.
   */
  const run = async (message: string, ...hard: Parameters<typeof plan>) =>
    search(await parseQuery({ message }, async () => plan(...hard)));
  const shirts = term('category', 'shirts');
  for (const symbol of ['Rs.', 'Rs', 'INR', '₹']) {
    const quote = 'under ' + symbol + '1,500';
    assert.equal(
      (await run('shirts ' + quote, shirts, term('price', '1,500', 'gte', quote, symbol))).total,
      74,
    );
  }
  const range = 'between 1200 and 2500';
  assert.equal(
    (
      await run(
        'shirts ' + range,
        shirts,
        term('price', '1200', 'gt', range),
        term('price', '2500', 'lt', range),
      )
    ).status,
    'matched',
  );
  for (const amount of ['$1500', '-1500', '+1500', '1500.999'])
    assert.equal(
      (await run('shirts under ' + amount, shirts, term('price', '1500', 'lt', 'under ' + amount)))
        .status,
      'clarify',
    );
  const q = 'trousers waist 32 inseam 32';
  const hard = [term('category', 'trousers'), term('waist', '32')];
  assert.equal((await run(q, ...hard)).status, 'clarify');
  assert.equal((await run(q, ...hard, term('inseam', '32'))).total, 10);
  assert.equal(
    (
      await run(
        'Can you show me navy shirts in L for under 1,500?',
        shirts,
        term('color', 'navy'),
        term('size', 'L'),
        term('price', '1,500', 'lt', 'under 1,500'),
      )
    ).status,
    'empty',
  );
  /**
   * Combine several acceptable values in one field so the verifier can check that the word "or"
   * links alternatives within one clause.
   *
   * @example
   * Input: list("size", "L", "XL")
   * Output: { field: "size", terms: ["L","XL"], quote: "L or XL", ... }
   *
   * @example
   * Input: list("color", "navy", "black")
   * Output: One colour clause with the quote "navy or black".
   */
  const list = (f: string, ...terms: string[]) => ({
    ...term(f, terms[0]),
    terms,
    quote: terms.join(' or '),
  });
  assert.equal(
    (
      await run(
        'navy or black shirts, size L or XL',
        shirts,
        list('color', 'navy', 'black'),
        list('size', 'L', 'XL'),
      )
    ).status,
    'matched',
  );
});
