import { search } from './services/search.ts';
import { createInterface } from 'node:readline';
import { extract, helpRetriever } from './providers/gemini.ts';
import { parseQuery } from './services/query.ts';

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
    console.log(JSON.stringify(parseOnly ? parsed : search(parsed)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Parsing failed');
    process.exitCode = 1;
    break;
  }
}
