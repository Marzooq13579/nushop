import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { plan, term as t, understatedSignals } from '../test/helpers.ts';
import { parseQuery } from '../src/services/query.ts';
import { search } from '../src/services/search.ts';
import type { answerHelp } from '../src/services/help.ts';
// Scripted provider output for offline grounding checks. Live mode scores real API citations.
const sources = new Map<number, [string, string]>([
  [0, ['HC-001|When delivery is free', 'free on orders of Rs 999']],
  [3, ['HC-002|Delays', 'Tracking updates every 12 hours.']],
  [13, ['HC-007|What to do', 'upload a photo']],
  [14, ['HC-007|What happens next', 'We ship a replacement at no cost']],
  [15, ['HC-008|', 'COD is available']],
  [19, ['HC-014|Exchanging for a different size', 'exchange it for another size']],
  [20, ['HC-014|Returning for a refund', 'Returns are accepted']],
]);
import type { Query } from '../src/schemas/query.ts';
const targets = [
  ['HC-001', 2, 'https://nushop.in/help/delivery-charges#when-delivery-is-free'],
  ['HC-001', 2, 'https://nushop.in/help/delivery-charges#express-delivery'],
  ['HC-002', 2, 'https://nushop.in/help/delivery-timelines#standard-delivery'],
  ['HC-002', 2, 'https://nushop.in/help/delivery-timelines#delays'],
  ['HC-003', 1, 'https://nushop.in/help/refund-timelines#after-we-receive-the-item'],
  ['HC-003', 1, 'https://nushop.in/help/refund-timelines#when-the-money-reaches-you'],
  ['HC-004', 1, 'https://nushop.in/help/cancel-order#before-dispatch'],
  ['HC-004', 1, 'https://nushop.in/help/cancel-order#after-dispatch'],
  ['HC-005', 1, 'https://nushop.in/help/size-guide#mens-shirts'],
  ['HC-005', 1, 'https://nushop.in/help/size-guide#mens-trousers'],
  ['HC-005', 1, 'https://nushop.in/help/size-guide#womens-kurtas-and-dresses'],
  ['HC-006', 2, 'https://nushop.in/help/payment-methods#what-we-accept'],
  ['HC-006', 2, 'https://nushop.in/help/payment-methods#emi'],
  ['HC-007', 2, 'https://nushop.in/help/damaged-item#what-to-do'],
  ['HC-007', 2, 'https://nushop.in/help/damaged-item#what-happens-next'],
  ['HC-008', 1, 'https://nushop.in/help/cod'],
  ['HC-010', 4, 'https://nushop.in/help/offers-coupons#using-a-coupon'],
  ['HC-010', 4, 'https://nushop.in/help/offers-coupons#sale-items'],
  ['HC-011', 1, 'https://nushop.in/help/contact'],
  ['HC-014', 3, 'https://nushop.in/help/returns-exchanges#exchanging-for-a-different-size'],
  ['HC-014', 3, 'https://nushop.in/help/returns-exchanges#returning-for-a-refund'],
  ['HC-014', 3, 'https://nushop.in/help/returns-exchanges#how-to-start-one'],
];
const dir = new URL('../data/help_centre/', import.meta.url);
const articles = readdirSync(dir)
  .filter((f) => f.endsWith('.md'))
  .map((f) => readFileSync(new URL(f, dir), 'utf8'));
const help: Query = { ...plan(), intent: 'help' },
  scope: Query = { ...plan(), intent: 'out_of_scope' },
  context: Query = { ...plan(), intent: 'clarification' };
/**
 * Create a category clause for an offline example so a test can specify the desired plan
 * independently of the model.
 *
 * @example
 * Input: cat("shirt")
 * Output: { field: "category", op: "anyOf", terms: ["shirt"], ... }
 *
 * @example
 * Input: cat("trousers")
 * Output: A category clause retaining the literal plural "trousers".
 */
const cat = (s: string) => t('category', s),
  /**
   * Build a colour clause for a scripted search or follow-up. Keep the supplied wording
   * available for evidence checks.
   *
   * @example
   * Input: color("navy")
   * Output: { field: "color", terms: ["navy"], quote: "navy", ... }
   *
   * @example
   * Input: color("white")
   * Output: A color clause with terms ["white"].
   */
  color = (s: string) => t('color', s),
  /**
   * Create a clothing-size clause without treating the value as a waist or inseam measurement.
   *
   * @example
   * Input: size("L")
   * Output: { field: "size", terms: ["L"], ... }
   *
   * @example
   * Input: size("XXL")
   * Output: A size clause with quote "XXL".
   */
  size = (s: string) => t('size', s);
/**
 * Build a strict price ceiling for the scripted shopper messages. The literal quote supplies
 * evidence for the less-than operator.
 *
 * @example
 * Input: cap("1500")
 * Output: { field: "price", op: "lt", terms: ["1500"], quote: "under 1500", ... }
 *
 * @example
 * Input: cap("1200")
 * Output: A price clause excluding exactly 1200.
 */
const cap = (s: string) => t('price', s, 'lt', 'under ' + s);
const formal = t('occasion', 'formal'),
  stock = t('stock', 'in stock'),
  cotton = t('material', 'cotton');
/**
 * Copy a fixture plan and add explicit ascending price order. The quote lets the verifier
 * distinguish requested sorting from inferred preference.
 *
 * @example
 * Input: cheapest(plan())
 * Output: A new plan with sort "price_asc" and sortQuote "cheapest".
 *
 * @example
 * Input: cheapest(plan(size("L")))
 * Output: Same sort plus the original size L constraint.
 */
const cheapest = (q: Query): Query => ({ ...q, sort: 'price_asc', sortQuote: 'cheapest' });
const first = plan(color('navy'), cat('shirt'), size('L'), cap('1500'));
type Example = [Query, number | string, number[]?];
export const cases: Example[] = [
  [first, 0],
  [cheapest(plan(formal, cat('trousers'), t('waist', '32'))), 6],
  [{ ...plan(), preferences: ['wedding', 'not too flashy'], signals: understatedSignals }, 436],
  [plan(cotton, cat('kurta'), size('L')), 8],
  [{ ...plan(color('white'), cat('shirt')), preferences: ['not the expensive ones'] }, 23],
  [context, 'clarify'],
  [cheapest(plan(cat('trousers'))), 115],
  [plan(t('material', 'linen'), cat('shirts')), 28],
  [plan(color('maroon'), cat('kurta'), cap('1400')), 10],
  [plan(color('black'), cat('dress'), size('M'), stock), 3],
  [plan(cat('trousers'), t('waist', '34'), t('inseam', '32')), 11],
  [plan(formal, cat('shirt'), cap('1000'), stock), 7],
  [scope, 'out_of_scope'],
  [plan(t('embellishment', 'sequin'), cat('dress'), cap('3000')), 8],
  [plan(t('sleeve', 'half'), cotton, cat('shirt'), size('L')), 6],
  [plan(cat('kurta'), t('work', 'embroidered', 'noneOf', 'not embroidered')), 53],
  [help, 'answered', [20]],
  [help, 'answered', [19]],
  [help, 'answered', [0]],
  [help, 'abstained'],
  [help, 'answered', [15]],
  [help, 'abstained'],
  [help, 'abstained'],
  [help, 'abstained'],
  [scope, 'out_of_scope'],
];
const extras: [string, ...Example][] = [
  ['How do I return a damaged item?', help, 'answered', [13, 14]],
  ['Is delivery free and can I exchange sizes?', help, 'answered', [0, 19]],
  ['How often do tracking updates come through?', help, 'answered', [3]],
  ['shirts under 1500', plan(cat('shirts'), t('stock', '1500', 'lt', 'under 1500')), 'clarify'],
  ['shirts < 1500', plan(cat('shirts'), t('price', '1500', 'gte', '< 1500')), 74],
  ['shirts up to ₹1,500', plan(cat('shirts'), t('price', '1,500', 'lt', 'up to ₹1,500')), 75],
  [
    'shirts not navy and not black',
    plan(cat('shirts'), t('color', 'navy', 'noneOf'), color('black')),
    'clarify',
  ],
  [
    'shirts not navy and not black',
    plan(cat('shirts'), t('color', 'navy', 'noneOf'), t('color', 'black', 'noneOf')),
    102,
  ],
  [
    'affordable navy shirts in L',
    { ...plan(), preferences: ['affordable navy shirts in L'] },
    'clarify',
  ],
  ['wedding dresses only', { ...plan(cat('dresses')), preferences: ['wedding'] }, 'clarify'],
  ['shirts without cotton', plan(cat('shirts'), t('material', 'cotton', 'noneOf')), 72],
  ['trousers waist 32in', plan(cat('trousers'), t('waist', '32', 'anyOf', 'waist 32in', 'in')), 22],
  [
    'trousers waist 34 inseam 32',
    plan(cat('trousers'), t('waist', '32'), t('inseam', '34')),
    'clarify',
  ],
  [
    'shirts between 2500 and 1200',
    plan(
      cat('shirts'),
      t('price', '2500', 'gte', 'between 2500 and 1200'),
      t('price', '1200', 'lte', 'between 2500 and 1200'),
    ),
    'clarify',
  ],
  ['shirts under 1,50,0', plan(cat('shirts'), cap('1,50,0')), 'clarify'],
  ['Is delivery free and can I pay with Bitcoin?', help, 'abstained'],
  ['Has my refund been issued?', help, 'abstained'],
  ['Do you exchange colours?', help, 'abstained'],
  ['What is the return pickup fee?', help, 'abstained'],
  ['Can I return without a receipt?', help, 'abstained'],
];
/**
 * Check the exact source identity and policy wording rather than accepting any clickable
 * citation.
 *
 * Flow: Compare IDs, versions and URLs in order. Read each expected section from the article
 * fixture and confirm both its text and link appear in the message.
 *
 * @example
 * Input: An abstaining answer with citations: [] and ids: []
 * Output: Returns undefined with all checks passing.
 *
 * @example
 * Input: An answer with no citations when ids = [0]
 * Output: Throws an assertion error for the missing delivery source.
 */
export function checkHelp(
  r: Pick<ReturnType<typeof answerHelp>, 'message' | 'citations'>,
  ids: number[],
) {
  assert.deepEqual(
    r.citations.map((c) => [c.id, c.version, c.url]),
    ids.map((i) => targets[i]),
  );
  for (const c of r.citations) {
    const body = articles.find((a) => a.includes('article_id: ' + c.id))!.split('---')[2];
    const section = body.includes('## ') ? body.split('## ' + c.section)[1].split('## ')[0] : body;
    assert.ok(r.message.includes(section.trim().replace(/\s+/g, ' ')));
    assert.ok(r.message.includes('](' + c.url + ')'));
  }
}
/**
 * Run one scripted example through real parsing and search with a fake extractor. This isolates
 * backend regressions from provider variability.
 *
 * Flow: Check the input and call count. Supply fixture quotes for help, then assert the
 * expected status, variant count or citations before returning the result.
 *
 * @example
 * Input: First supplied navy shirt message and cases[0]
 * Output: Promise resolving to { status: "empty", total: 0, ... }.
 *
 * @example
 * Input: Supplied cotton kurta size L message and cases[3]
 * Output: Promise resolving to { status: "matched", total: 8, ... }.
 */
async function run(message: string, [q, expected, ids = []]: Example) {
  let calls = 0;
  const result = search(
    await parseQuery({ message }, async (input) => {
      calls++;
      assert.equal(input, message);
      if (q.intent === 'help')
        return {
          ...q,
          support: {
            parts: [
              {
                question: message,
                sources: ids.map((id) => {
                  const [key, quote] = sources.get(id)!;
                  return { key, quote };
                }),
              },
            ],
          },
        };
      return q;
    }),
  );
  assert.equal(calls, 1);
  assert.equal(
    result.status,
    typeof expected === 'number' ? (expected ? 'matched' : 'empty') : expected,
    message + ' ' + result.query.unresolved,
  );
  if (typeof expected === 'number') assert.equal(result.total, expected, message);
  if (q.intent === 'help') {
    assert.ok('citations' in result);
    checkHelp(result, ids);
  }
  return result;
}
/**
 * Coordinate the offline language fixtures for the development set. The expected plans are
 * scripted so these checks do not measure live Gemini accuracy.
 *
 * Flow: Read 31 messages, run the standalone cases, carry previous plans through six follow-up
 * turns and finish with the extra cases. An assertion stops the run on divergence.
 *
 * @example
 * Input: Bundled messages and matching catalog
 * Output: Promise<void> and a summary of 25 standalone, 6 chain and 20 extra checks.
 *
 * @example
 * Input: Fixture containing only 30 usable lines
 * Output: Promise rejected by the input count assertion.
 */
export async function runCases() {
  const lines = readFileSync(new URL('../data/dev_queries.txt', import.meta.url), 'utf8')
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith('#'));
  assert.equal(lines.length, 31);
  for (const [i, c] of cases.entries()) {
    const r = await run(lines[i], c);
    if (i === 1)
      assert.deepEqual(
        r.results.map((x) => x.price),
        [1550, 2350, 2400],
      );
    if (i === 2) {
      assert.ok(r.results.every((x) => x.productId === 'P-04013'));
      assert.equal(r.results[0].price, 2599);
      assert.equal(r.results[0].size, 'M');
    }
    if (i === 6) assert.equal(r.results[0].price, 1299);
  }
  let previous: Query | undefined;
  for (const [i, count] of [0, 4, 0, 115, 20, 7].entries()) {
    const message = lines[25 + i].replace(/^chain: /, '');
    const parsed = await parseQuery({ message, previous }, async () => {
      if (i === 0 || i === 3) return cases[i === 0 ? 0 : 6][0];
      const edit = [null, color('white'), cap('1200'), null, t('waist', '30'), color('beige')][i]!;
      return {
        ...plan(edit),
        followUp: true,
        framing: [[], ['then'], [], [], ['actually'], ['any']][i],
      };
    });
    previous = parsed;
    const r = search(parsed);
    assert.equal(r.total, count);
    assert.equal(r.status, count ? 'matched' : 'empty');
    if (i >= 3) assert.equal(parsed.sort, 'price_asc');
  }
  for (const [message, ...example] of extras) await run(message, example);
  console.log(
    'Scripted dev: 25 passed. Contextual chain turns: 6 passed. Extra checks:',
    extras.length,
  );
}
