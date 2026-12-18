import { buildHelpRetriever } from '../src/providers/gemini.ts';
import { sections } from '../src/services/help.ts';
const free = 'HC-001|When delivery is free',
  exchange = 'HC-014|Exchanging for a different size';
const cases: [string, ...string[]][] = [
  ['Is delivery free?', free],
  ['How much is express shipping?', 'HC-001|Express delivery'],
  ['Can I pay cash on delivery?', 'HC-008|'],
  ['How long do I have to return something?', 'HC-014|Returning for a refund'],
  ['Can I exchange sizes?', exchange],
  [
    'How do I return a damaged item and what happens next?',
    'HC-007|What to do',
    'HC-007|What happens next',
  ],
  ['Is delivery free and can I exchange sizes?', free, exchange],
  ['Can I pay in monthly installments?', 'HC-006|EMI'],
  ['Can I stack coupons?', 'HC-010|Using a coupon'],
  ['How can I speak to a human?', 'HC-011|'],
  ['When will my money hit my bank account?', 'HC-003|When the money reaches you'],
  ['Can I cancel after dispatch?', 'HC-004|After dispatch'],
];
/**
 * Measure candidate recall separately from answer correctness. The optional hybrid run must
 * actually use vectors to count as a hybrid score.
 *
 * Flow: Build and warm the index, check expected keys against each shortlist, then count
 * individual hits and fully covered questions. Abort scoring if retrieval falls back to another
 * mode.
 *
 * @example
 * Input: node eval/retrieval.ts
 * Output: Prints lexical Recall@6 and complete-question counts.
 *
 * @example
 * Input: --hybrid with an unavailable embedding provider
 * Output: Reports that hybrid is unavailable and sets exit code 1.
 */
for (const mode of process.argv.includes('--hybrid') ? ['lexical', 'hybrid'] : ['lexical']) {
  const index = buildHelpRetriever({ ...process.env, HELP_RETRIEVAL_MODE: mode });
  await index.warm();
  let hits = 0,
    total = 0,
    complete = 0;
  for (const [question, ...keys] of cases) {
    if (keys.some((k) => !sections.has(k))) throw Error('Missing reference section ' + keys);
    const result = await index.retrieve(question);
    if (result.mode !== mode) {
      console.error('Hybrid unavailable. No hybrid score recorded.');
      process.exitCode = 1;
      break;
    }
    const missed = keys.filter((k) => !result.documents.some((d) => d.key === k));
    if (missed.length) console.log(mode, question, 'missed', missed);
    else complete++;
    hits += keys.length - missed.length;
    total += keys.length;
  }
  if (!process.exitCode)
    console.log(mode, 'Recall@6', hits + '/' + total, 'complete', complete + '/' + cases.length);
}
