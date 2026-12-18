import { query } from '../src/schemas/query.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRetriever } from '../src/services/retrieval.ts';
import { createExtractor } from '../src/providers/gemini.ts';
import { plan } from './helpers.ts';
const docs = Array.from({ length: 9 }, (_, i) => ({
  key: String(i),
  title: 'Policy',
  text: 'shipping ' + i,
}));
const base = {
  file: '',
  dimensions: 2,
  namespace: 'fixture',
  /**
   * Simulate an unavailable embedding service for both document and query calls. The retriever
   * must remain useful when vector requests reject.
   *
   * @example
   * Input: A document embedding attempt
   * Output: Promise rejected with Error("offline").
   *
   * @example
   * Input: A query embedding attempt
   * Output: The same rejection without a network call.
   */
  embed: async () => {
    throw Error('offline');
  },
};
test('auto keeps small collections intact and large collections fall back to bounded BM25', async () => {
  let calls = 0;
  const options = {
    ...base,
    /**
     * Count failed embedding attempts so the test can distinguish skipped work from a failed
     * vector build.
     *
     * @example
     * Input: First invocation with calls = 0
     * Output: Increments calls to 1 and rejects.
     *
     * @example
     * Input: Another invocation with calls = 1
     * Output: Increments calls to 2 and rejects.
     */
    embed: async () => {
      calls++;
      throw Error();
    },
  };
  const small = createRetriever(docs, options);
  await small.warm();
  assert.equal((await small.retrieve('anything')).documents.length, 9);
  assert.equal(calls, 0);
  const large = createRetriever(
    docs.map((d) => ({ ...d, text: d.text.repeat(200) })),
    options,
  );
  await large.warm();
  const result = await large.retrieve('shipping');
  assert.equal(result.mode, 'lexical');
  assert.equal(result.documents.length, 6);
  assert.equal(calls, 1);
});
test('semantic retrieval, cache invalidation, corrupt file and query failure', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'nushop-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'cache.json');
  await writeFile(file, '{');
  let count = 0;
  const opts = {
    ...base,
    file,
    mode: 'hybrid',
    /**
     * Provide deterministic two-dimensional vectors to test ranking, cache reuse and provider
     * failure without a live model.
     *
     * Flow: For queries return the target direction except for the simulated shipping outage.
     * For documents increment count and encode the numeric suffix.
     *
     * @example
     * Input: embed("section 8", false)
     * Output: Resolves to [1, 0] and increments the document counter.
     *
     * @example
     * Input: embed("shipping", true)
     * Output: Rejects without incrementing the document counter.
     */
    embed: async (text: string, query: boolean) => {
      if (query) {
        if (text === 'shipping') throw Error();
        return [1, 0];
      }
      count++;
      return text.endsWith('8') ? [1, 0] : [0, 1];
    },
  };
  const index = createRetriever(docs, opts);
  await Promise.all([index.warm(), index.warm()]);
  assert.equal(count, 9);
  const result = await index.retrieve('postage');
  assert.equal(result.mode, 'hybrid');
  assert.equal(result.documents[0].key, '8');
  assert.equal((await index.retrieve('shipping')).mode, 'lexical');
  assert.doesNotMatch(await readFile(file, 'utf8'), /postage|shipping/);
  await createRetriever(docs, opts).warm();
  assert.equal(count, 9);
  const edited = [...docs.slice(1, 8), { ...docs[8], text: 'changed' }];
  await createRetriever(edited, opts).warm();
  assert.equal(count, 10);
  assert.equal(Object.keys(JSON.parse(await readFile(file, 'utf8'))).length, 8);
  await createRetriever(edited, { ...opts, namespace: 'other' }).warm();
  assert.equal(count, 18);
});
test('reject citations outside retrieved evidence', async () => {
  let calls = 0;
  const extract = createExtractor(
    { GEMINI_API_KEY: 'fixture' },
    () => async () => ({
      text: JSON.stringify(
        ++calls === 1
          ? { ...plan(), intent: 'help' }
          : { parts: [{ question: 'shipping', sources: [{ key: '8', quote: 'shipping' }] }] },
      ),
    }),
    createRetriever(docs, { ...base, mode: 'lexical' }),
  );
  assert.deepEqual(query.parse(await extract('shipping')).support, { parts: [] });
  assert.equal(calls, 2);
});
