import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { dirname } from 'node:path';

type Doc = { key: string; title: string; text: string };
type Options = {
  mode?: string;
  embed: (text: string, query: boolean, signal?: AbortSignal) => Promise<number[] | undefined>;
  namespace: string;
  file: string;
  dimensions: number;
};
/**
 * Normalize searchable text and fold regular plurals so related terms can match without changing
 * article wording.
 * Only the scoring copy is changed. The original section remains available for verbatim quotes.
 *
 * @example
 * Input: "Returns and coupons"
 * Output: ["return", "and", "coupon"]
 *
 * @example
 * Input: "COD: 2 days!"
 * Output: ["cod", "2", "days"]
 */
const tokens = (s: string) =>
  (
    s
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  ).map((word) => word.replace(/^([a-z]{3,}[^siu])s$/, '$1'));
/**
 * Precompute term frequencies and document lengths once. The returned scorer produces one
 * relevance score per document in input order.
 * A term found in fewer sections carries more weight. Length normalization keeps longer articles
 * from winning simply by repeating words.
 *
 * Count occurrences within each section and how many sections contain each term. Each distinct
 * query term contributes once. Score positions stay aligned with the input documents, including
 * zero scores.
 *
 * @example
 * Input: bm25(["returns", "delivery"])("returns")
 * Output: [0.693147..., 0]
 *
 * @example
 * Input: bm25(["returns", "delivery"])("coupon")
 * Output: [0, 0] (neither section contains the term)
 */
function bm25(texts: string[]) {
  const df = new Map<string, number>();
  const rows = texts.map((text) => {
    const words = tokens(text),
      counts = new Map<string, number>();
    for (const term of words) counts.set(term, (counts.get(term) ?? 0) + 1);
    for (const term of counts.keys()) df.set(term, (df.get(term) ?? 0) + 1);
    return { counts, length: words.length };
  });
  const avg = rows.reduce((sum, row) => sum + row.length, 0) / rows.length || 1;
  return (query: string) => {
    const terms = [...new Set(tokens(query))];
    return rows.map(({ counts, length }) =>
      terms.reduce((sum, t) => {
        const tf = counts.get(t) ?? 0;
        return (
          sum +
          (Math.log((rows.length + 1) / ((df.get(t) ?? 0) + 0.5)) * tf * 2.2) /
            (tf + 1.2 * (0.25 + (0.75 * length) / avg))
        );
      }, 0),
    );
  };
}
/**
 * Check embedding dimensions and normalize the vector so a dot product measures cosine
 * similarity. Reject invalid or zero vectors.
 * A zero vector has no direction, so it cannot provide a meaningful similarity score.
 *
 * @example
 * Input: v = [3, 4], d = 2
 * Output: Float32Array approximately [0.6, 0.8]
 *
 * @example
 * Input: v = [0, 0], d = 2
 * Output: undefined (a zero vector has no direction)
 */
function unit(v: unknown, d: number) {
  if (!Array.isArray(v) || v.length !== d || !v.every(Number.isFinite)) return;
  const norm = Math.hypot(...v);
  if (norm && Number.isFinite(norm)) return Float32Array.from(v, (x) => x / norm);
}
/**
 * Choose full, lexical or hybrid retrieval. Auto uses all sections when the serialized
 * collection is at most 12,000 UTF-16 code units, avoiding an unnecessary embedding call.
 * The decision uses all serialized sections together. Explicit full, lexical or hybrid mode
 * overrides the automatic choice.
 *
 * The returned functions share the document order, keyword index, vectors and retry timer across
 * questions. Full mode skips ranking. Ranked modes can serve keyword results while vectors load.
 *
 * @example
 * Input: docs = [{ key: "H1|Returns", title: "Help", text: "Returns accepted." }], opts = {
 *   mode: "auto", ... }
 * Output: { warm, retrieve } with retrieve("returns") resolving to { mode: "full", documents:
 *   docs }
 *
 * @example
 * Input: docs = [], opts = { mode: "unknown", ... }
 * Output: Throws Error("Invalid HELP_RETRIEVAL_MODE")
 */
export function createRetriever(docs: Doc[], opts: Options) {
  const { file, dimensions, embed } = opts;
  const mode = opts.mode || 'auto';
  if (!['full', 'auto', 'lexical', 'hybrid'].includes(mode))
    throw Error('Invalid HELP_RETRIEVAL_MODE');
  const full = mode === 'full' || (mode === 'auto' && JSON.stringify(docs).length <= 12000);
  const texts = full ? [] : docs.map((d) => [d.title, d.key.split('|')[1], d.text].join('\n'));
  const lexical = bm25(texts);
  let vectors: Float32Array[] | undefined,
    pending: Promise<void> | undefined,
    retryAt = 0;
  /**
   * Load document vectors from the content cache and embed missing entries. Publish vectors only
   * after all rows succeed so their positions stay aligned with documents.
   * The cache key includes the embedding namespace, dimensions and section text. Editing one
   * section does not invalidate unrelated entries.
   *
   * Validate cached vectors before reuse. A partial build can save completed rows for the next
   * attempt. If writing the cache fails, a complete in-memory index remains usable.
   *
   * @example
   * Input: Captured texts = ["Returns"], dimensions = 2, empty cache, embed resolves to [3, 4]
   * Output: Promise<void>; vectors contains one normalized row approximately [0.6, 0.8]
   *
   * @example
   * Input: One document, dimensions = 2, cached vector [0, 5] under its current hash
   * Output: Promise<void>; vectors contains [0, 1] and embed is never called
   */
  async function build() {
    const cache = await readFile(file, 'utf8')
      .then((s) => JSON.parse(s))
      .catch(() => null);
    const hashes = texts.map((s) =>
      createHash('sha256')
        .update(JSON.stringify([opts.namespace, dimensions, s]))
        .digest('hex'),
    );
    const next: Record<string, number[]> = {};
    const rows: Float32Array[] = [];
    let changed = false;
    try {
      for (const [i, key] of hashes.entries()) {
        let raw: number[] | undefined = next[key] ?? cache?.[key];
        let vector = unit(raw, dimensions);
        if (!vector) {
          changed = true;
          raw = await embed(texts[i], false);
          vector = unit(raw, dimensions);
          if (!vector) throw Error('Invalid embedding');
        }
        if (!raw) throw Error('Missing embedding');
        next[key] = raw;
        rows.push(vector);
      }
      vectors = rows;
    } finally {
      const complete = rows.length === texts.length;
      if (changed || (complete && Object.keys(cache ?? {}).length !== Object.keys(next).length)) {
        try {
          await mkdir(dirname(file), { recursive: true });
          const tmp = file + '.' + randomUUID();
          await writeFile(tmp, JSON.stringify(complete ? next : { ...cache, ...next }));
          await rename(tmp, file);
        } catch {
          console.warn('Help vector cache unavailable. Using memory.');
        }
      }
    }
  }
  /**
   * Delay further embedding attempts after a failure so lexical retrieval can continue during
   * the outage.
   * The cooldown lasts 60 seconds. A later request can try embeddings again without restarting
   * the server.
   *
   * @example
   * Input: Date.now() = 1000 milliseconds
   * Output: undefined; retryAt becomes 61000
   *
   * @example
   * Input: A second failure at Date.now() = 75000 milliseconds
   * Output: undefined; retryAt becomes 135000, starting a fresh cooldown
   */
  function fallback() {
    retryAt = Date.now() + 60000;
    console.warn('Help embeddings unavailable. Using lexical retrieval for 60 seconds.');
  }
  /**
   * Start one shared vector build when needed. Concurrent callers reuse the pending promise to
   * avoid duplicate embedding work.
   * The caller can start warming in the background and serve keyword matches while vectors are
   * being prepared.
   *
   * @example
   * Input: Captured mode = "lexical", vectors absent
   * Output: Resolved Promise<void> with no embedding calls
   *
   * @example
   * Input: Hybrid mode, no vectors, cooldown expired, build already pending
   * Output: The existing pending promise; no second build starts
   */
  function warm() {
    if (full || mode === 'lexical' || vectors || Date.now() < retryAt) return Promise.resolve();
    return (pending ??= build()
      .catch(fallback)
      .finally(() => {
        pending = undefined;
      }));
  }
  /**
   * Select evidence candidates for a question. In hybrid mode fuse lexical and semantic ranks,
   * falling back to lexical matches while embeddings are unavailable.
   * Each ranking contributes up to 12 candidates. Combining their positions avoids comparing raw
   * keyword and vector scores directly.
   *
   * Compare the normalized question vector with each document vector. Each ranked list
   * contributes 1 / (60 + rank), starting at rank one. A section near the top of both lists
   * benefits from both scores.
   *
   * Embedding failures trigger a cooldown and keyword fallback. Explicit cancellation propagates
   * to the caller instead.
   *
   * @example
   * Input: message = "returns", lexical mode with one matching section H1
   * Output: Promise resolving to { mode: "lexical", documents: [{ key: "H1|Returns", ... }] }
   *
   * @example
   * Input: message = "returns", full mode, docs = [returnsDoc, shippingDoc]
   * Output: Promise resolving to { mode: "full", documents: [returnsDoc, shippingDoc] }
   */
  async function retrieve(message: string, signal?: AbortSignal) {
    if (full) return { mode: 'full', documents: docs };
    const scores = lexical(message);
    /**
     * Order document indices by decreasing score, preserving document order for ties so rankings
     * are deterministic.
     * Returning indices keeps the score arrays aligned with the original documents for both
     * ranking methods.
     *
     * @example
     * Input: [0.2, 0.8, 0.8]
     * Output: [1, 2, 0]
     *
     * @example
     * Input: [0, 0, 0]
     * Output: [0, 1, 2] (ties keep the original order)
     */
    const rank = (values: number[]) =>
      values.map((_, i) => i).sort((a, b) => values[b] - values[a] || a - b);
    const words = rank(scores).filter((i) => scores[i] > 0);
    /**
     * Turn ranked indices into a bounded shortlist so at most six sections reach the evidence
     * selector in ranked modes.
     * The order of the supplied IDs becomes the order of documents passed to the evidence
     * selector.
     *
     * @example
     * Input: docs = [a, b], result("lexical", [1, 0])
     * Output: { mode: "lexical", documents: [b, a] }
     *
     * @example
     * Input: docs = [a, b, c, d, e, f, g], result("hybrid", [6, 5, 4, 3, 2, 1, 0])
     * Output: { mode: "hybrid", documents: [g, f, e, d, c, b] }
     */
    const result = (mode: string, ids: number[]) => ({
      mode,
      documents: ids.slice(0, 6).map((i) => docs[i]),
    });
    if (!vectors) void warm();
    if (vectors && Date.now() >= retryAt) {
      try {
        const q = unit(await embed(message, true, signal), dimensions);
        if (!q) throw Error('Invalid embedding');
        const semantic = rank(vectors.map((v) => v.reduce((s, x, j) => s + x * q[j], 0)));
        const fused = scores.map(() => 0);
        for (const list of [words, semantic])
          list.slice(0, 12).forEach((id, i) => {
            fused[id] += 1 / (61 + i);
          });
        return result('hybrid', rank(fused));
      } catch {
        if (signal?.aborted) throw signal.reason;
        fallback();
      }
    }
    return result('lexical', words);
  }
  return { warm, retrieve };
}
