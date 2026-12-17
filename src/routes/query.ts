import { Router } from 'express';
import { understand } from '../controllers/query.ts';
import type { Extractor } from '../schemas/query.ts';

export function queryRoutes(extract: Extractor) {
  return Router().post('/search', understand(extract, true)).post('/parse', understand(extract));
}
