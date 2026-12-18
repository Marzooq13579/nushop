import { respond } from './services/response.ts';
import { createInterface } from 'node:readline';
import { extract, helpRetriever } from './providers/gemini.ts';
import { parseQuery } from './services/query.ts';

/**
 * Run the same parsing and response services as HTTP for a command-line question or a stream of
 * input lines.
 *
 * Flow: Await retrieval warmup, read arguments or stdin and skip blank or comment lines.
 * Consecutive chain: lines pass the previous plan to parseQuery. Other lines reset it. Print
 * the plan or call respond. The first error stops processing with exit code 1.
 *
 * @example
 * Input: --parse "Loom & Co Sequin Maxi Dress"
 * Output: One JSON plan with a title clause, without product cards.
 *
 * @example
 * Input: stdin lines "chain: cheapest trousers" then "chain: actually in waist 30" with valid
 * extraction
 * Output: Two JSON replies. The second keeps trousers and ascending price while adding waist
 * 30.
 */
await helpRetriever.warm();
const args = process.argv.slice(2);
const parseOnly = args[0] === '--parse';
if (parseOnly) args.shift();
const lines = args.length ? [args.join(' ')] : createInterface({ input: process.stdin });
let previous;
for await (const line of lines) {
  if (!line.trim().startsWith('chain:')) previous = undefined;
  const message = line.trim().replace(/^chain:\s*/, '');
  if (!message || message.startsWith('#')) continue;
  try {
    const parsed = await parseQuery({ message, previous }, extract);
    if (line.trim().startsWith('chain:')) previous = parsed;
    if (parseOnly) console.log(JSON.stringify(parsed));
    else {
      const reply = respond(parsed);
      console.log(
        JSON.stringify({
          ...reply,
          query: reply.settings.show_reasoning ? reply.query : undefined,
        }),
      );
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Parsing failed');
    process.exitCode = 1;
    break;
  }
}
