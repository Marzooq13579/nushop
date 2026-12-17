import { respond } from './services/response.ts';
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
