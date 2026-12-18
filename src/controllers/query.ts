import { respond } from '../services/response.ts';
import type { RequestHandler } from 'express';
import type { Extractor } from '../schemas/query.ts';
import { parseQuery } from '../services/query.ts';

/**
 * Build a handler shared by the interpretation and search endpoints. The returned async
 * function writes JSON to the response.
 *
 * Flow: Pass req.body to parseQuery. For parse-only requests return the plan directly.
 * Otherwise call respond, choosing grouped cards only for view=products. Rejections reach
 * Express error handling.
 *
 * @example
 * Input: runSearch=false, body={ message: "cotton shirts" } with a matching extractor
 * Output: { intent: "product_search", hard: [materialCotton, categoryShirts], ... }
 *
 * @example
 * Input: runSearch=true, view=products, a plan matching two SKUs of one product
 * Output: { status: "matched", total: 2, results: [{ matchingSkus: ["A","B"], ... }], ... }
 */
export function understand(extract: Extractor, runSearch = false): RequestHandler {
  return async (req, res) => {
    const parsed = await parseQuery(req.body, extract);
    res.json(runSearch ? respond(parsed, req.query.view === 'products') : parsed);
  };
}
