import { checkScope, refine } from './refine.ts';
import { catalog } from '../catalog/index.ts';
import { clean } from '../catalog/normalize.ts';
import { resolveCategories } from './resolve.ts';
import { priceSuffix, verify } from './evidence.ts';
import { input, query, type Extractor, type Query, type Clause } from '../schemas/query.ts';

export class QueryError extends Error {
  status: number;
  /**
   * Attach an HTTP status to a parsing failure so callers can distinguish invalid input from
   * provider failures.
   * For example, a malformed request gets 400, while an unavailable model gets 503 so clients
   * can handle them differently.
   *
   * @example
   * Input: new QueryError(503, "Gemini unavailable")
   * Output: QueryError { status: 503, message: "Gemini unavailable" }
   *
   * @example
   * Input: new QueryError(400, "Missing message")
   * Output: QueryError { status: 400, message: "Missing message" }
   */
  constructor(status: number, message: string, options?: ErrorOptions) {
    super(message, options);
    this.status = status;
  }
}

/**
 * Build a local plan for the longest exact catalog title with an optional supported price bound.
 * Return undefined when the remaining words need interpretation.
 * Several products may share a title. The plan keeps the title as a filter so search can check
 * all their variants.
 *
 * Try the longest title first, then check whether a shorter title leaves a valid price
 * condition. When including extra descriptors, require agreement across products sharing the
 * title.
 *
 * @example
 * Input: "Loom & Co Sequin Maxi Dress"
 * Output: { intent: "product_search", hard: [{ field: "title", op: "anyOf", terms: ["Loom & Co
 *   Sequin Maxi Dress"], ... }], ... }
 *
 * @example
 * Input: "Loom & Co Sequin Maxi Dress in XL"
 * Output: undefined (the extractor must interpret the extra size constraint)
 */
function titleQuery(message: string): Query | undefined {
  const words = message.split(/\s+/);
  // Longest exact title wins. Never discard trailing shopper requirements.
  for (let n = words.length; n >= Math.max(1, words.length - 8); n--) {
    const name = words.slice(0, n).join(' ');
    const products = catalog.titles.get(clean(name));
    if (!products) continue;
    const hard: Clause[] = [
      { field: 'title', op: 'anyOf', quote: name, terms: [name], unit: null },
    ];
    if (n !== words.length) {
      const price = priceSuffix(words.slice(n).join(' '));
      if (!price) continue;
      hard.push(price);
      // Expose only literal descriptors shared by every product bearing the title.
      for (const [field, value] of Object.entries(products[0].attributes)) {
        if (
          typeof value !== 'string' ||
          !clean(value) ||
          !(' ' + clean(name) + ' ').includes(' ' + clean(value) + ' ')
        )
          continue;
        const bindings = catalog.fields.get(field);
        if (
          bindings?.length !== 1 ||
          bindings[0].type !== 'string' ||
          bindings[0].source !== 'attribute'
        )
          continue;
        if (products.every((p) => p.attributes[field] === value))
          hard.push({ field, op: 'anyOf', quote: value, terms: [value], unit: null });
      }
    }
    return {
      message,
      intent: 'product_search',
      hard,
      preferences: [],
      sort: 'relevance',
      sortQuote: null,
      reference: null,
      unresolved: [],
    };
  }
}

/**
 * Validate the request and try the title shortcut before calling the extractor. Check the
 * proposed evidence, resolve categories and merge valid edits before search. Throws QueryError
 * on input, format or provider failures.
 * The returned plan describes what to search for. Stock checks and product selection happen
 * later in search.
 *
 * Reject invalid input before spending a model call. Abort extraction on timeout. Invalid JSON
 * or schema failures produce a 502, while provider unavailability produces a 503.
 *
 * Verify new words before merging filters. Otherwise inherited terms like "white" could appear
 * unsupported when the shopper simply says "show XL instead".
 *
 * @example
 * Input: body = { message: "under 1500" }, extract = a provider returning a matching price
 *   clause
 * Output: Promise resolving to { message: "under 1500", hard: [{ field: "price", op: "lt",
 *   terms: ["1500"], ... }], ... }
 *
 * @example
 * Input: body = { message: "" }, extract = any provider
 * Output: Rejected promise with QueryError { status: 400, ... }; provider never called
 */
export async function parseQuery(
  body: unknown,
  extract: Extractor,
  timeoutMs = 60000,
): Promise<Query> {
  const request = input.safeParse(body);
  if (!request.success) throw new QueryError(400, 'Provide one message of 1–2000 characters.');
  const { message } = request.data;
  const exact = titleQuery(message);
  if (exact) return exact;
  let result: unknown;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    result = await Promise.race([
      extract(message, controller.signal, request.data.previous),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('timeout'));
          controller.abort();
        }, timeoutMs);
      }),
    ]);
  } catch (error) {
    if (error instanceof SyntaxError) throw new QueryError(502, 'Invalid Gemini JSON.');
    throw new QueryError(
      503,
      'Gemini unavailable. Check API key or ADC, project access and quota.',
    );
  } finally {
    clearTimeout(timer);
  }
  const parsed = query.safeParse(result);
  if (!parsed.success) throw new QueryError(502, 'Unexpected Gemini response format.');
  const prior = request.data.previous;
  const edit = prior ? checkScope(message, parsed.data) : parsed.data;
  if (
    edit.followUp &&
    prior &&
    edit.sortQuote &&
    edit.sortQuote === prior.sortQuote &&
    edit.sort === prior.sort &&
    !clean(message).includes(clean(edit.sortQuote))
  ) {
    edit.sort = 'relevance';
    edit.sortQuote = null;
  }
  const delta = resolveCategories(verify(message, edit), catalog);
  return { ...refine(delta, request.data.previous), message };
}
