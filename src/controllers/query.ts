import { search } from '../services/search.ts';
import type { RequestHandler } from 'express';
import type { Extractor } from '../schemas/query.ts';
import { parseQuery } from '../services/query.ts';

export function understand(extract: Extractor, runSearch = false): RequestHandler {
  return async (req, res) => {
    const parsed = await parseQuery(req.body, extract);
    res.json(
      runSearch
        ? search(parsed, undefined, req.query.view === 'products' ? 'products' : undefined)
        : parsed,
    );
  };
}
