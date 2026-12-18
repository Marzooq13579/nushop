import type { Catalog } from '../catalog/index.ts';
import { category, clean, key } from '../catalog/normalize.ts';
import type { Query, Clause } from '../schemas/query.ts';

/**
 * Prefer literal catalog categories. Split a compound label only when its modifier has one
 * supported interpretation. Check suggested alternatives against the catalog and flag ambiguity.
 * A real multi-word category wins before any split is attempted. Multiple valid splits leave the
 * term unresolved.
 *
 * Try each word boundary between a modifier and a category. The modifier must occur in an
 * observed string field and the remaining words must identify a category leaf. Only then can one
 * phrase become two filters.
 *
 * @example
 * Input: q.hard = [{ field: "category", op: "anyOf", terms: ["cotton shirts"], ... }], index
 *   with Shirts and cotton only under material
 * Output: { ...q, hard: [{ field: "material", terms: ["cotton"], ... }, { field: "category",
 *   terms: ["shirts"], ... }], ... }
 *
 * @example
 * Input: q.hard = [{ field: "category", op: "anyOf", terms: ["Maxi Dress"], ... }], index
 *   containing the exact leaf "Maxi Dress"
 * Output: { ...q, hard: [{ field: "category", terms: ["Maxi Dress"], ... }], unresolved: [] }
 *   (no split)
 */
export function resolveCategories(q: Query, index: Catalog): Query {
  if (q.intent !== 'product_search' || q.unresolved.length || q.reference) return q;
  const unresolved = [...q.unresolved];
  const hard = q.hard.flatMap((c): Clause[] => {
    if (c.field !== 'category' || c.op !== 'anyOf' || c.terms.length !== 1 || c.unit) return [c];
    const term = c.terms[0];
    if (index.leaves.has(category(term, index.leaves)) || index.parents.has(clean(term)))
      return [c];
    const candidates: Clause[][] = [];
    const words = term.trim().split(/\s+/);
    for (let i = 1; i < words.length; i++) {
      const noun = words.slice(i).join(' '),
        modifier = words.slice(0, i).join(' ');
      if (!index.leaves.has(category(noun, index.leaves))) continue;
      for (const [field, values] of index.values) {
        if (
          !values.has(key(field, modifier)) ||
          !index.fields.get(field)?.some((b) => b.type === 'string')
        )
          continue;
        candidates.push([
          { ...c, quote: modifier, field, terms: [modifier] },
          { ...c, quote: noun, terms: [noun] },
        ]);
      }
    }
    // Resolve literal and compound categories first. A model suggestion cannot override them.
    if (!candidates.length && c.catalogCategory) {
      const label = index.leaves.get(clean(c.catalogCategory));
      if (label) return [{ ...c, terms: [label] }];
      unresolved.push(term);
    }
    if (candidates.length > 1) unresolved.push(term);
    return candidates.length === 1 ? candidates[0] : [c];
  });
  return { ...q, hard, unresolved };
}
