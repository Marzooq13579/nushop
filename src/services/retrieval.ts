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
// Fold regular English plurals for retrieval only. Preserve original citation text.
const tokens = (s: string) =>
  (
    s
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  ).map((word) => word.replace(/^([a-z]{3,}[^siu])s$/, '$1'));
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
function unit(v: unknown, d: number) {
  if (!Array.isArray(v) || v.length !== d || !v.every(Number.isFinite)) return;
  const norm = Math.hypot(...v);
  if (norm && Number.isFinite(norm)) return Float32Array.from(v, (x) => x / norm);
}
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
  function fallback() {
    retryAt = Date.now() + 60000;
    console.warn('Help embeddings unavailable. Using lexical retrieval for 60 seconds.');
  }
  function warm() {
    if (full || mode === 'lexical' || vectors || Date.now() < retryAt) return Promise.resolve();
    return (pending ??= build()
      .catch(fallback)
      .finally(() => {
        pending = undefined;
      }));
  }
  async function retrieve(message: string, signal?: AbortSignal) {
    if (full) return { mode: 'full', documents: docs };
    const scores = lexical(message);
    const rank = (values: number[]) =>
      values.map((_, i) => i).sort((a, b) => values[b] - values[a] || a - b);
    const words = rank(scores).filter((i) => scores[i] > 0);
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
