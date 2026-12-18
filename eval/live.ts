import { createApp } from '../src/app.ts';
import { extract } from '../src/providers/gemini.ts';
import { cases, checkHelp } from './cases.ts';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import type { Query } from '../src/schemas/query.ts';
import { search } from '../src/services/search.ts';
import { plan, term } from '../test/helpers.ts';
const lines = readFileSync(new URL('../data/dev_queries.txt', import.meta.url), 'utf8')
  .split(/\r?\n/)
  .filter((x) => x && !x.startsWith('#'))
  .map((s) => s.replace(/^chain: /, ''));
assert.equal(lines.length, 31);
const server = createApp(extract).listen(0, '127.0.0.1');
await new Promise<void>((r) => server.once('listening', r));
const addr = server.address();
assert.ok(addr && typeof addr === 'object');
const url = 'http://127.0.0.1:' + addr.port + '/api/v1/query/search?view=products';
const chains: Query[] = [
  cases[0][0],
  ...[1500, 1200].map((n) =>
    plan(
      term('category', 'shirt'),
      term('color', 'white'),
      term('size', 'L'),
      term('price', String(n), 'lt'),
    ),
  ),
  cases[6][0],
  plan(term('category', 'trousers'), term('waist', '30')),
  plan(term('category', 'trousers'), term('waist', '30'), term('color', 'beige')),
];
let failed = 0;
/**
 * Run a real HTTP evaluation by zero-based fixture index. The returned plan can become context
 * for the next message.
 *
 * Flow: Send message and previous plan, compare the response with the expected status, cards,
 * sort or citations and log the outcome. Assertion failures increment failed. Transport
 * failures can reject before scoring.
 *
 * @example
 * Input: run(0) with the expected empty reply
 * Output: Logs PASS for case 1 and resolves to its query.
 *
 * @example
 * Input: run(1) with a response reporting the wrong total
 * Output: Logs FAIL for case 2, increments failed and returns the response query if present.
 */
async function run(i: number, previous?: Query) {
  const message = lines[i];
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, previous }),
  });
  const data = await response.json();
  const [q, expected, ids = []] = cases[i] ?? [chains[i - 25], [0, 4, 0, 115, 20, 7][i - 25]];
  try {
    assert.ok(response.ok);
    assert.equal(
      data.status,
      typeof expected === 'number' ? (expected ? 'matched' : 'empty') : expected,
    );
    if (typeof expected === 'number') {
      assert.equal(data.total, expected);
      const reference = search(q, undefined, 'products');
      assert.deepEqual(data.results, reference.results);
      if ([1, 6, 28, 29, 30].includes(i)) assert.equal(data.query.sort, 'price_asc');
    }
    if (q.intent === 'help') checkHelp(data, ids);
    console.log('PASS', i + 1, message, data.status, data.total);
  } catch {
    failed++;
    console.log(
      'FAIL',
      i + 1,
      message,
      JSON.stringify({
        status: data.status,
        total: data.total,
        query: data.query,
        error: data.error,
      }),
    );
  }
  return data.query;
}
let next = 0;
/**
 * Consume standalone cases from a shared counter. Increment before awaiting so parallel workers
 * claim different indices in one process.
 *
 * @example
 * Input: next = 24 with no competing worker
 * Output: Runs index 24 once and resolves when next reaches 25.
 *
 * @example
 * Input: next = 25
 * Output: Resolves without sending another request.
 */
async function worker() {
  while (next < 25) await run(next++);
}
/**
 * Run three linked messages sequentially so each turn can reuse the actual plan from the
 * preceding HTTP response. Separate chains can run concurrently.
 *
 * @example
 * Input: chain(25)
 * Output: Executes indices 25, 26 and 27 in order with fresh initial context.
 *
 * @example
 * Input: chain(28)
 * Output: Executes 28 through 30 and checks the trousers refinements independently.
 */
async function chain(start: number) {
  let previous;
  for (let i = start; i < start + 3; i++) previous = await run(i, previous);
}
try {
  await Promise.all([worker(), worker(), worker()]);
  await Promise.all([chain(25), chain(28)]);
  console.log(31 - failed, 'of 31 passed');
  if (failed) process.exitCode = 1;
} finally {
  server.close();
}
