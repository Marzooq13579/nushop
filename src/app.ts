import { catalog } from './catalog/index.ts';
import { fileURLToPath } from 'node:url';
import express, { type ErrorRequestHandler } from 'express';
import { queryRoutes } from './routes/query.ts';
import { QueryError } from './services/query.ts';
import type { Extractor } from './schemas/query.ts';

/**
 * Assemble the Express app around an injected extractor so HTTP tests can run without a real
 * model. The caller owns the listening socket.
 *
 * Flow: Register the UI and JSON parser, health and product routes, then mount queryRoutes and
 * the error handler. Product details require both identifiers and include sold-out siblings
 * after available ones.
 *
 * @example
 * Input: createApp(extract), then GET /health
 * Output: 200 { status: "ok" } without calling Gemini
 *
 * @example
 * Input: GET /api/v1/product?id=unknown&sku=missing
 * Output: 404 { error: "Product unavailable." }
 */
export function createApp(extract: Extractor) {
  const app = express();
  app.disable('x-powered-by');
  app.get('/', (_, res) =>
    res.sendFile(fileURLToPath(new URL('../client/index.html', import.meta.url))),
  );
  app.use('/assets', express.static(fileURLToPath(new URL('../dist/', import.meta.url))));
  app.use(express.json({ limit: '16kb' }));
  app.get('/health', (_, res) => {
    res.json({ status: 'ok' });
  });
  app.get('/api/v1/product', (req, res) => {
    const { id, sku } = req.query;
    const product = catalog.products.find(
      (p) => p.product_id === id && p.variants.some((v) => v.sku === sku),
    );
    if (!product) {
      res.status(404).json({ error: 'Product unavailable.' });
      return;
    }
    const { product_id, title, brand, attributes, variants } = product;
    res.json({
      product_id,
      title,
      brand,
      attributes,
      variants: variants
        .map(({ sku, price, options, stock }) => ({ sku, price, options, stock }))
        .sort((a, b) => Number(!a.stock) - Number(!b.stock) || a.price - b.price),
    });
  });
  app.use('/api/v1/query', queryRoutes(extract));
  /**
   * Translate failures from JSON parsing and route handlers into safe HTTP responses. Preserve
   * expected QueryError details and hide unexpected exception text.
   *
   * Flow: Check typed errors first, then malformed or oversized bodies, then the generic server
   * failure.
   *
   * @example
   * Input: new QueryError(503, "Provider unavailable")
   * Output: 503 { error: "Provider unavailable" }
   *
   * @example
   * Input: Error containing internal details
   * Output: 500 { error: "Internal server error." }
   */
  const errors: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof QueryError) res.status(err.status).json({ error: err.message });
    else if (err.status === 400 || err.status === 413)
      res.status(err.status).json({ error: 'Invalid request body.' });
    else res.status(500).json({ error: 'Internal server error.' });
  };
  app.use(errors);
  return app;
}
