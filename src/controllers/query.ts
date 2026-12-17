import { respond } from '../services/response.ts';
import type { RequestHandler } from 'express';
import type { Extractor } from '../schemas/query.ts';
import { parseQuery } from '../services/query.ts';

export function understand(extract: Extractor, runSearch = false): RequestHandler {
  return async (req, res) => {
    const parsed = await parseQuery(req.body, extract);
    res.json(runSearch ? respond(parsed, req.query.view === 'products') : parsed);
  };
}
