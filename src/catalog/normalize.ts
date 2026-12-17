import type { Product } from '../schemas/catalog.ts';
export const clean = (v: string) => v.normalize('NFC').trim().toLowerCase().replace(/\s+/gu, ' ');
export const unitKey = (s: string) => clean(s).replace(/^inch(?:es)?$/, 'in');
export const fieldKey = (v: string) => clean(v.replace(/[_-]/g, ' ')).replace(/^colour$/, 'color');
const sizes = new Map(
  Object.entries({
    'extra small': 'xs',
    small: 's',
    medium: 'm',
    large: 'l',
    'extra large': 'xl',
    'extra extra large': 'xxl',
    '2xl': 'xxl',
    '3xl': 'xxxl',
  }),
);
export function key(field: string, v: string) {
  const word = clean(v);
  return field === 'size' ? (sizes.get(word) ?? word) : word;
}
// Keep recorded values intact. Only expand a missing spelling when it has one match.
const spelling = (s: string) => s.replace(/(?<=\p{L})[-‐‑](?=\p{L})/gu, ' ');
export function observedKey(field: string, raw: string, values?: Set<string>) {
  const term = key(field, raw);
  if (!values || values.has(term)) return term;
  const normalized = spelling(term);
  if (!normalized.includes(' ')) return term;
  let match: string | undefined;
  for (const value of values) {
    if (spelling(value) !== normalized) continue;
    if (match !== undefined) return term;
    match = value;
  }
  return match ?? term;
}
function plural(s: string) {
  return /[^aeiou]y$/.test(s)
    ? s.slice(0, -1) + 'ies'
    : s + (/(s|x|z|ch|sh)$/.test(s) ? 'es' : 's');
}
export function category(raw: string, leaves: Map<string, string>) {
  const term = clean(raw);
  if (leaves.has(term)) return term;
  const candidates = [...leaves.keys()].filter((x) => plural(term) === x || plural(x) === term);
  return candidates.length === 1 ? candidates[0] : term;
}
export type Fact = { value: string | number; quote: string };
export type Vocabulary = Map<string, Set<string>>;

export function sparse(p: Product) {
  return (
    p.variants.length === 1 &&
    !p.option_types.length &&
    !Object.keys(p.attributes).length &&
    !Object.keys(p.variants[0].options).length
  );
}
// Only decode this observed title format. Never infer a multi-variant option from a title.
export function recover(p: Product, values: Vocabulary, leaves: Map<string, string>) {
  const facts = new Map<string, Fact>();
  const parts = p.title.split(/\s+[-–]\s+/);
  if (parts.length !== 3) return facts;
  const [head, color, measure] = parts;
  const words = head.split(/\s+/);
  const last = words.pop()!;
  const leaf = category(last, leaves);
  const declared = p.category_path.at(-1);
  if (!leaves.has(leaf) || (declared && clean(declared) !== leaf)) return facts;
  if (!declared) facts.set('category', { value: leaves.get(leaf)!, quote: last });
  if (values.get('color')?.has(clean(color))) facts.set('color', { value: color, quote: color });
  if (values.get('size')?.has(key('size', measure)))
    facts.set('size', { value: measure, quote: measure });
  else if (/^w\d+$/i.test(measure) && values.get('waist')?.has(measure.slice(1)))
    facts.set('waist', { value: Number(measure.slice(1)), quote: measure });
  const prefix = clean(words.join(' '));
  const materials = values.get('material') ?? new Set<string>();
  const matches = [...materials].filter(
    (m) =>
      prefix === m ||
      (prefix.startsWith(m + ' ') && values.get('cut')?.has(prefix.slice(m.length + 1))),
  );
  if (matches.length !== 1 || !facts.has('color') || !(facts.has('size') || facts.has('waist')))
    return new Map<string, Fact>();
  const m = matches[0];
  facts.set('material', { value: m, quote: head.slice(0, m.length) });
  if (m !== prefix)
    facts.set('cut', {
      value: prefix.slice(m.length + 1),
      quote: words.join(' ').slice(m.length + 1),
    });
  return facts;
}
