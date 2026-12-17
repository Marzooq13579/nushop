import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.ts';
import { plan, term } from './helpers.ts';
import { search } from '../src/services/search.ts';
import { parseQuery } from '../src/services/query.ts';
import { ingest } from '../src/catalog/index.ts';
const title = 'Loom & Co Sequin Maxi Dress';
test('whole title skips Gemini and returns each available variant across distinct products', async (t) => {
  let calls = 0;
  const server = createApp(async () => {
    calls++;
    throw Error();
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const url = 'http://127.0.0.1:' + addr.port + '/api/v1/';
  const response = await fetch(url + 'query/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: title.toLowerCase().replace('sequin', '  sequin'),
    }),
  });
  const data = await response.json();
  assert.equal(calls, 0);
  assert.equal(data.total, 10);
  assert.equal(data.results.length, 10);
  assert.equal(new Set(data.results.map((v: { productId: string }) => v.productId)).size, 3);
  for (const v of data.results) {
    assert.equal(v.title, title);
    assert.ok(v.stock > 0);
  }
  const v = data.results.find((x: { productId: string }) => x.productId === 'P-04230');
  const detail = await (
    await fetch(url + 'product?' + new URLSearchParams({ id: v.productId, sku: v.sku }))
  ).json();
  assert.equal(detail.variants.length, 4);
  assert.equal(detail.variants.at(-1).stock, 0);
  assert.equal(detail.attributes.length, 'maxi');
});
test('a verified compound category splits without losing price constraints', async () => {
  const message = title + ' under 1500';
  const q = await parseQuery({ message }, async () =>
    plan(
      term('brand', 'Loom & Co'),
      term('embellishment', 'Sequin'),
      term('category', 'Maxi Dress'),
      term('price', '1500', 'lt', 'under 1500'),
    ),
  );
  assert.equal(search(q).total, 4);
  assert.ok(q.hard.some((c) => c.field === 'length'));
  assert.equal(
    search(
      plan(
        term('category', 'Maxi Dress'),
        term('brand', 'Loom & Co'),
        term('embellishment', 'sequin'),
      ),
    ).total,
    10,
  );
});
test('unseen modifiers must be unique and actual compound categories take priority', () => {
  const p = {
    product_id: '1',
    title: 'Example',
    category_path: ['Coats'],
    attributes: { finish: 'Moon Dust' },
    variants: [{ sku: '1', options: {}, stock: 1, price: 100 }],
  };
  const q = plan(term('category', 'Moon Dust Coat'));
  assert.equal(search(q, ingest([p])).total, 1);
  assert.equal(
    search(q, ingest([{ ...p, attributes: { ...p.attributes, material: 'Moon Dust' } }])).status,
    'clarify',
  );
  assert.equal(
    search(
      q,
      ingest([p, { ...p, product_id: '2', category_path: ['Moon Dust Coats'], attributes: {} }]),
    ).results[0].productId,
    '2',
  );
});
