import { catalog } from './index.ts';
/**
 * Print a compact inventory report for reviewing ingestion without sending any shopper text to
 * Gemini.
 *
 * Flow: Read the initialized catalog and serialize its statistics, field names and leaf labels
 * as formatted JSON.
 *
 * @example
 * Input: npm run catalog with bundled data
 * Output: JSON containing stats.products = 155 and stats.variants = 537.
 *
 * @example
 * Input: CATALOG_PATH points to a JSON file containing []
 * Output: JSON with zero counts, fields: [] and categories: [].
 */
console.log(
  JSON.stringify(
    {
      stats: catalog.stats,
      fields: [...catalog.fields.keys()],
      categories: [...catalog.leaves.values()],
    },
    null,
    2,
  ),
);
