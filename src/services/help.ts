import type { Support } from '../schemas/query.ts';
import { readFileSync, readdirSync } from 'node:fs';
const dir = new URL('../../data/help_centre/', import.meta.url);
type Section = {
  id: string;
  title: string;
  section: string;
  updated?: string;
  version: number;
  url: string;
  text: string;
};
/**
 * Index current Markdown sections by article ID and heading to make citations reproducible.
 * Invalid articles and duplicate current IDs are excluded.
 * The article status determines eligibility. The version is kept for citations rather than used
 * to choose between duplicate IDs.
 *
 * Split articles at level-two headings. Each heading becomes part of the lookup key and the
 * public URL anchor. Removing duplicate IDs after the scan also excludes the first ambiguous
 * copy.
 *
 * @example
 * Input: ["---\narticle_id: H1\nstatus: current\ntitle: Offers\nversion: 2\nurl:
 *   https://nushop.in/help/offers\n---\n## Codes\nOne per order."]
 * Output: Map { "H1|Codes" => { id: "H1", section: "Codes", version: 2, text: "One per order.",
 *   url: "https://nushop.in/help/offers#codes", ... } }
 *
 * @example
 * Input: Two copies of the same current article with ID H1, no other files
 * Output: Map {} (both copies are excluded)
 */
export function buildSections(files: string[]) {
  const index = new Map<string, Section>();
  const ids = new Set<string>(),
    duplicates = new Set<string>();
  for (const file of files) {
    const [, front, body] = file.split(/^---[ \t]*\r?$/m);
    if (!front || !body) continue;
    const entries = [...front.matchAll(/^(\w+):[ \t]*(.+)$/gm)].map(([, k, v]) => [k, v.trim()]);
    const { article_id: id, status, title, version, url } = Object.fromEntries(entries);
    if (
      status !== 'current' ||
      !id ||
      !/^[\w-]+$/.test(id) ||
      !title ||
      !/^https:\/\/nushop\.in\/help\/[\w-]+$/.test(url) ||
      !/^[1-9]\d*$/.test(version) ||
      new Set(entries.map(([k]) => k)).size !== entries.length
    )
      continue;
    if (ids.has(id)) duplicates.add(id);
    ids.add(id);
    const parts = body.trim().split(/(?=^## )/m);
    for (const part of parts) {
      const heading = part.match(/^## (.+)/)?.[1]?.trim() ?? '';
      if (!heading && parts.length > 1) continue;
      const key = id + '|' + heading;
      if (index.has(key)) duplicates.add(id);
      const anchor = heading
        .toLowerCase()
        .replace(/[^\w\s-]/g, '')
        .replace(/\s+/g, '-');
      const text = part
        .replace(/^## .+/, '')
        .trim()
        .replace(/\s+/g, ' ');
      if (text)
        index.set(key, {
          id,
          title,
          version: Number(version),
          updated: Object.fromEntries(entries).last_updated,
          url: url + (anchor ? '#' + anchor : ''),
          section: heading || title,
          text,
        });
    }
  }
  for (const [k, v] of index) if (duplicates.has(v.id)) index.delete(k);
  return index;
}
export const sections = buildSections(
  readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .map((f) => readFileSync(new URL(f, dir), 'utf8')),
);

export const helpDocuments = Array.from(sections, ([key, { title, text }]) => ({
  key,
  title,
  text,
}));
/**
 * Collapse whitespace so layout differences do not invalidate otherwise identical questions or
 * quotations.
 * Case and punctuation are preserved so a quote must still match the actual policy wording.
 *
 * @example
 * Input: "  One   per\norder.  "
 * Output: "One per order."
 *
 * @example
 * Input: "  Is shipping FREE?  "
 * Output: "Is shipping FREE?" (case and punctuation survive)
 */
const normalize = (s: string) => s.trim().replace(/\s+/g, ' ');
/**
 * Verify that every question part is covered and each quote occurs in a current section. Return
 * the original passages with citations, or abstain if any check fails.
 * If one part of a multi-part question lacks evidence, the whole answer is withheld to avoid
 * implying that every part was verified.
 *
 * Join the proposed question parts in order to catch a model answering only half the request.
 * Look up each source and include repeated sections once. A verified quote can still be
 * irrelevant.
 *
 * @example
 * Input: message = "Can I stack coupons?", selection = { parts: [{ question: "Can I stack
 *   coupons?", sources: [{ key: "HC-010|Using a coupon", quote: "One coupon per order" }] }] }
 * Output: { status: "answered", citations: [{ id: "HC-010", section: "Using a coupon", ... }],
 *   message: "...", ... }
 *
 * @example
 * Input: message = "Where is my order?", selection = { parts: [] }
 * Output: { status: "abstained", citations: [], contact: "https://nushop.in/help/contact", ...
 *   }
 */
export function answerHelp(message: string, selection?: Support, index = sections) {
  const contact = Array.from(index.values()).find((s) => s.url.endsWith('/contact'));
  const abstain = {
    status: 'abstained',
    contact: contact?.url,
    message:
      'I cannot verify that from the current help articles.' +
      (contact ? ' [Contact support](' + contact.url + ')' : ''),
    citations: [],
  };
  const parts = selection?.parts;
  if (!parts?.length || normalize(parts.map((p) => p.question).join(' ')) !== normalize(message))
    return abstain;
  const unique = new Map<string, Section>();
  for (const part of parts) {
    if (!part.sources.length) return abstain;
    for (const { key, quote } of part.sources) {
      const section = index.get(key);
      if (!section || !normalize(quote) || !section.text.includes(normalize(quote))) return abstain;
      unique.set(key, section);
    }
  }
  const matched = [...unique.values()];
  return {
    status: 'answered',
    message: matched
      .map((s) => s.text + ' [' + s.title + ' / ' + s.section + '](' + s.url + ')')
      .join('\n'),
    citations: matched.map(({ id, title, section, url, version, updated }) => ({
      id,
      title,
      section,
      url,
      version,
      updated,
    })),
  };
}
