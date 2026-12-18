import { Router } from 'express';
import { understand } from '../controllers/query.ts';
import type { Extractor } from '../schemas/query.ts';

/**
 * Register both POST handlers on a router mounted under /api/v1/query. Sharing the extractor
 * keeps interpretation consistent.
 *
 * Flow: Build two understand handlers. Only the search handler requests execution after
 * parsing.
 *
 * @example
 * Input: POST /parse with a valid shopper message
 * Output: The handler returns a verified query plan.
 *
 * @example
 * Input: POST /search?view=products with a valid product search
 * Output: The handler returns a response with grouped product cards.
 */
export function queryRoutes(extract: Extractor) {
  return Router().post('/search', understand(extract, true)).post('/parse', understand(extract));
}
