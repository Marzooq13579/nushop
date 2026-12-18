import type { Product } from '../schemas/catalog.ts';
/**
 * Produce a stable comparison string while preserving the original display label elsewhere. NFC
 * joins equivalent Unicode sequences before case and spacing comparisons.
 *
 * @example
 * Input: "  Navy   Blue "
 * Output: "navy blue"
 *
 * @example
 * Input: "SHIRTS"
 * Output: "shirts"
 */
export const clean = (v: string) => v.normalize('NFC').trim().toLowerCase().replace(/\s+/gu, ' ');
/**
 * Normalize inch spellings before comparing measurement units. This changes labels only and
 * never converts numeric values.
 *
 * @example
 * Input: " Inches "
 * Output: "in"
 *
 * @example
 * Input: "CM"
 * Output: "cm"
 */
export const unitKey = (s: string) => clean(s).replace(/^inch(?:es)?$/, 'in');
/**
 * Create a shared lookup key for attribute and option names so different sellers can use
 * separators or spelling variants.
 *
 * @example
 * Input: "Sleeve_Length"
 * Output: "sleeve length"
 *
 * @example
 * Input: "Colour"
 * Output: "color"
 */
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
/**
 * Normalize a catalog value for its field. Clothing size aliases apply only to size so words
 * like Large keep their meaning elsewhere.
 *
 * @example
 * Input: key("size", "Extra Large")
 * Output: "xl"
 *
 * @example
 * Input: key("brand", "Large")
 * Output: "large"
 */
export function key(field: string, v: string) {
  const word = clean(v);
  return field === 'size' ? (sizes.get(word) ?? word) : word;
}
// Keep recorded values intact. Only expand a missing spelling when it has one match.
/**
 * Compare words across space and hyphen spellings without changing punctuation next to numbers.
 * This is an internal comparison form only.
 *
 * @example
 * Input: "off-white"
 * Output: "off white"
 *
 * @example
 * Input: "size-32"
 * Output: "size-32"
 */
const spelling = (s: string) => s.replace(/(?<=\p{L})[-‐‑](?=\p{L})/gu, ' ');
/**
 * Resolve a missing spelling using observed values for that field. An exact stored value always
 * wins.
 *
 * Flow: Apply key first, then compare spelling variants. Return the normalized input when there
 * is no unique alternative rather than choosing between labels.
 *
 * @example
 * Input: observedKey("color", "off white", new Set(["off-white"]))
 * Output: "off-white"
 *
 * @example
 * Input: observedKey("color", "off white", new Set(["off white","off-white"]))
 * Output: "off white"
 */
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
/**
 * Generate a possible regular English plural for category matching. The caller checks the
 * candidate against known labels before using it.
 *
 * @example
 * Input: "dress"
 * Output: "dresses"
 *
 * @example
 * Input: "berry"
 * Output: "berries"
 */
function plural(s: string) {
  return /[^aeiou]y$/.test(s)
    ? s.slice(0, -1) + 'ies'
    : s + (/(s|x|z|ch|sh)$/.test(s) ? 'es' : 's');
}
/**
 * Resolve singular or plural wording to one known category key without rewriting the stored
 * label. Ambiguous or unknown words stay in their cleaned form.
 *
 * @example
 * Input: category("Shirt", leaves containing only "shirts")
 * Output: "shirts"
 *
 * @example
 * Input: category("pants", leaves containing only "trousers")
 * Output: "pants"
 */
export function category(raw: string, leaves: Map<string, string>) {
  const term = clean(raw);
  if (leaves.has(term)) return term;
  const candidates = [...leaves.keys()].filter((x) => plural(term) === x || plural(x) === term);
  return candidates.length === 1 ? candidates[0] : term;
}
export type Fact = { value: string | number; quote: string };
export type Vocabulary = Map<string, Set<string>>;

/**
 * Select records eligible for conservative title recovery. A title cannot safely specify which
 * of several variants owns a size or colour.
 *
 * @example
 * Input: One variant with empty options, no option types and no attributes
 * Output: true
 *
 * @example
 * Input: Two variants with empty options and no other metadata
 * Output: false
 */
export function sparse(p: Product) {
  return (
    p.variants.length === 1 &&
    !p.option_types.length &&
    !Object.keys(p.attributes).length &&
    !Object.keys(p.variants[0].options).length
  );
}
// Only decode this observed title format. Never infer a multi-variant option from a title.
/**
 * Extract traceable facts from a sparse product title using vocabulary learned from structured
 * records. The caller checks sparse before invoking this function.
 *
 * Flow: Split the title into head, colour and measurement. Check the category against the
 * declared leaf, validate colour and size or waist, then require one material interpretation
 * with an optional known cut. Return an empty map if the evidence is incomplete.
 *
 * @example
 * Input: "Cotton Shirt - Navy - L" with declared Shirts and recognized cotton, navy and L
 * Output: Map with material, color and size facts including the source quotes.
 *
 * @example
 * Input: "Cotton Shirt - Navy - L" with declared Trousers
 * Output: Empty Map because the title contradicts the declared category.
 */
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
