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
const normalize = (s: string) => s.trim().replace(/\s+/g, ' ');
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
