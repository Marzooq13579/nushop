import { productPage, previousSearch } from './pages.ts';
import React, { useState, useRef, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import './app.css';

const prompts = [
  ['shirt', 'Find a shirt', 'Navy shirt in L under ₹1500'],
  ['trousers', 'Compare prices', 'Cheapest formal trousers in 32'],
  ['return', 'Check exchanges', "If the size doesn't fit can I exchange it?"],
  ['truck', 'Ask about delivery', 'Do you ship to Nepal?'],
];
const paths = {
  shirt: 'M8 3 3 6 1 11l4 2 1-2v10h12V11l1 2 4-2-2-5-5-3c-1 4-7 4-8 0Z',
  trousers: 'M6 3h12l2 18h-6L12 9 10 21H4L6 3Zm0 3h12',
  return: 'M4 9h11a6 6 0 0 1 0 12h-5M9 4 4 9l5 5',
  truck:
    'M3 17V5h12v12H9m6-9h4l3 5v4h-2m-5 0h1M9 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm11 0a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  bag: 'M4 7h16l1 14H3L4 7Zm4 3V6a4 4 0 0 1 8 0v4',
  send: 'M12 20V4M5 11l7-7 7 7',
  clear: 'M4 11a8 8 0 1 1 2 7M4 5v6h6',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
};
/**
 * Render a named SVG from the shared path table. Buttons supply the accessible label, so the
 * decorative SVG is hidden from screen readers.
 *
 * @example
 * Input: { name: "shirt" }
 * Output: SVG using paths.shirt beside the shopping prompt.
 *
 * @example
 * Input: { name: "send" }
 * Output: SVG using paths.send on the submit button.
 */
function Icon({ name }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
const op = { anyOf: '=', noneOf: '≠', lt: '<', lte: '≤', gt: '>', gte: '≥' };
/**
 * Show the interpretation behind a reply so shoppers can spot incorrect constraints before
 * editing their question.
 *
 * Flow: Respect show_reasoning first. For help, list unique cited topics. For products, format
 * hard clauses, add implicit stock when needed, then show preferences and explicit sorting.
 *
 * @example
 * Input: Product plan with size XL, no explicit stock clause, no preferences and relevance
 * sorting
 * Output: Chips for "size = XL" and "stock > 0".
 *
 * @example
 * Input: data.settings.show_reasoning = false
 * Output: null, leaving the answer itself visible.
 */
function Chips({ data }) {
  if (data.settings?.show_reasoning === false) return null;
  const q = data.query;
  const chips =
    q.intent === 'help'
      ? ['route = help_centre', ...new Set((data.citations || []).map((c) => 'topic = ' + c.title))]
      : q.intent !== 'product_search'
        ? ['route = ' + q.intent]
        : [
            ...q.hard.map((c) =>
              [c.field, op[c.op], c.terms.join(' or '), c.unit].filter(Boolean).join(' '),
            ),
            ...(!q.hard.some((c) => c.field === 'stock') ? ['stock > 0'] : []),
            ...q.preferences.map((p) => 'prefer = ' + p),
            ...(q.sort === 'relevance' ? [] : ['sort = ' + q.sort]),
          ];
  return (
    <>
      <h3>
        {data.settings?.language === 'hi'
          ? '\u0938\u092e\u091d\u0947 \u0917\u090f \u092b\u093f\u0932\u094d\u091f\u0930'
          : data.settings?.language === 'hinglish'
            ? 'Aapke filters'
            : 'Understood as'}
      </h3>
      <div className={'chips ' + data.status}>
        {chips.map((x, i) => (
          <code key={i}>{x}</code>
        ))}
      </div>
    </>
  );
}
/**
 * Render one offer using its featured SKU while keeping other variants available for
 * inspection. An alternative must explain the condition that changed.
 *
 * Flow: Build the matching SKU set, supplement option labels with available facts and render
 * the summary. On expansion, toggle loads sibling variants. Use matching SKUs and stock to
 * distinguish eligible and unavailable rows.
 *
 * @example
 * Input: item={ sku: "A", matchingSkus: ["A","B"], price: 750, stock: 1, ... }
 * Output: A single card for A with both A and B identified as matches in the details.
 *
 * @example
 * Input: item={ sku: "C", matchingSkus: [], relaxed: "color", reason: "Colour: Black instead of
 * Teal", ... }
 * Output: A close-match card explaining the colour difference.
 */
function Offer({ item: v }) {
  const matches = new Set(v.matchingSkus ?? [v.sku]);

  const [open, setOpen] = useState(false);
  const [product, setProduct] = useState(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  /**
   * Expand or collapse the details panel without repeatedly fetching the same product. Avoid
   * duplicate requests while a fetch is in flight.
   *
   * Flow: Flip open, check the cache and loading state, then request details by product ID and
   * SKU. Store a successful response or show an error. Clear loading in either case.
   *
   * @example
   * Input: Closed card, product not loaded, successful HTTP response
   * Output: Promise<void>. Details open and product state holds the returned variants.
   *
   * @example
   * Input: Open card with product already loaded
   * Output: Promise<void>. Details close without a network call.
   */
  async function toggle() {
    setOpen(!open);
    if (open || product || loading) return;
    setLoading(true);
    setError(false);
    try {
      const response = await fetch(
        '/api/v1/product?' + new URLSearchParams({ id: v.productId, sku: v.sku }),
      );
      if (!response.ok) throw Error();
      setProduct(await response.json());
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }
  const facts = { ...v.options };
  for (const k of ['color', 'size', 'waist', 'inseam', 'material'])
    if (v[k] != null && !Object.keys(facts).some((s) => s.toLowerCase() === k)) facts[k] = v[k];
  return (
    <article className="offer">
      <button className="offerButton" aria-expanded={open} onClick={toggle}>
        <div className="thumb">
          <Icon
            name={
              /trouser/i.test(v.category) ? 'trousers' : /shirt/i.test(v.category) ? 'shirt' : 'bag'
            }
          />
        </div>
        <div>
          <b>{v.title}</b>
          <div className="facts">
            {Object.entries(facts)
              .filter(([, val]) => val != null)
              .map(([k, val]) => (/colou?r|material/i.test(k) ? '' : k + ' ') + val)
              .join(' · ')}
          </div>
          <strong>₹{v.price.toLocaleString('en-IN')}</strong> <small>{v.stock} in stock</small>
          <div className="sku">{v.sku}</div>
          {v.relaxed ? (
            <div className="closeLabel">
              <b>Close match</b> · {v.reason}
            </div>
          ) : (
            <div className="matchCount">
              Exact match · {matches.size} matching {matches.size === 1 ? 'variant' : 'variants'}
            </div>
          )}
          <span className="more">{open ? 'Hide details −' : 'Details & all variants +'}</span>
        </div>
      </button>
      {open && (
        <div className="variants">
          {error ? (
            <p role="alert">Could not load details. Close and reopen to retry.</p>
          ) : !product ? (
            <p>Loading variants…</p>
          ) : (
            <>
              <h3>
                {product.brand} · {product.product_id}
              </h3>
              <div className="facts">
                {Object.entries(product.attributes)
                  .filter(([, val]) => val != null)
                  .map(([key, val]) => key.replaceAll('_', ' ') + ': ' + String(val))
                  .join(' · ')}
              </div>
              <b>All variants of this product</b>
              {product.variants
                .toSorted((a, b) => Number(matches.has(b.sku)) - Number(matches.has(a.sku)))
                .map((row) => (
                  <div className="variant" key={row.sku}>
                    <div>
                      <div className={matches.has(row.sku) ? 'available' : 'other'}>
                        {!row.stock
                          ? 'Unavailable'
                          : matches.has(row.sku)
                            ? 'Exact match'
                            : Object.hasOwn(v.closeVariants ?? {}, row.sku)
                              ? 'Close match · ' + v.closeVariants[row.sku].reason
                              : 'Doesn’t match your filters'}
                      </div>
                      {Object.entries(row.options)
                        .map(([k, x]) => k + ' ' + x)
                        .join(' · ')}
                      <div className="sku">
                        {row.sku}
                        {row.sku === v.sku ? ' · Featured' : ''}
                      </div>
                    </div>
                    <div>
                      ₹{row.price.toLocaleString('en-IN')}
                      <div className={row.stock ? 'available' : 'sold'}>
                        {row.stock ? row.stock + ' in stock' : 'Out of stock'}
                      </div>
                    </div>
                  </div>
                ))}
            </>
          )}
        </div>
      )}
    </article>
  );
}
/**
 * Render simple double-asterisk emphasis as React nodes. Plain segments stay text so policy
 * copy does not need raw HTML rendering.
 *
 * @example
 * Input: { text: "Within **7 days**" }
 * Output: Text "Within " followed by a bold "7 days" and an empty trailing segment.
 *
 * @example
 * Input: { text: "Refund issued" }
 * Output: An array containing the single plain string "Refund issued".
 */
function Text({ text }) {
  return text.split('**').map((s, i) => (i % 2 ? <b key={i}>{s}</b> : s));
}
/**
 * Choose a presentation for the server status. Keep policy citations, close matches and exact
 * product lists visually distinct.
 *
 * Flow: Pair answered passages with citation metadata, show support for abstentions, and render
 * alternatives only in the empty branch. Matched results go to Products. Other statuses show
 * the server message.
 *
 * @example
 * Input: { data: { status: "answered", passages: ["Policy text"], citations: [source], ... } }
 * Output: A policy section with its source link and version details.
 *
 * @example
 * Input: { data: { status: "empty", alternatives: [], ... } }
 * Output: A no-match notice without product cards.
 */
function Answer({ data }) {
  const { message, status, results, citations } = data;
  if (status === 'answered')
    return (
      <>
        {data.summary && <p>{data.summary}</p>}
        {citations.map((c, i) => (
          <section key={c.url}>
            <p>
              <Text
                text={(data.passages ?? message.split('\n'))[i].replace(/ \[.*\]\(https:.*\)$/, '')}
              />
            </p>
            <aside className="source">
              <h3>Answered from</h3>
              <b>{c.title}</b>
              {c.section !== c.title && <div>Section: {c.section}</div>}
              <a href={c.url} target="_blank" rel="noreferrer">
                {c.url.replace('https://', '')} ↗
              </a>
              <div className="sku">
                {c.id} · v{c.version}
                {c.updated ? ' · updated ' + c.updated : ''}
              </div>
            </aside>
          </section>
        ))}
      </>
    );
  if (status === 'abstained') {
    if (data.summary)
      return (
        <aside>
          {data.summary}{' '}
          {data.contact && (
            <a href={data.contact} target="_blank" rel="noreferrer">
              {data.contactLabel}
            </a>
          )}
        </aside>
      );
    const [body, url] = message.split(' [Contact support](');
    return (
      <aside>
        <h3>Nothing found in help centre</h3>
        {body}
        {url && (
          <a href={url.slice(0, -1)} target="_blank" rel="noreferrer">
            Contact support ↗
          </a>
        )}
      </aside>
    );
  }
  if (status === 'empty')
    return (
      <>
        <aside className="notice">{data.summary ?? 'No exact match.'}</aside>
        {data.alternatives?.length > 0 && (
          <section className="suggestions">
            <h3>Close matches</h3>
            {!data.summary && <p>Each option changes just one requirement.</p>}
            {data.alternatives.map((item) => (
              <Offer key={JSON.stringify([item.productId, item.sku])} item={item} />
            ))}
          </section>
        )}
      </>
    );
  if (!results.length) return <aside className="notice">{message}</aside>;
  return <Products data={data} />;
}
/**
 * Page the grouped results locally so navigation never repeats the Gemini request. The headline
 * reports variants while the visible range counts product cards.
 *
 * Flow: Read page size from response settings, call productPage and render Offer for each
 * visible card. Navigation calls go to update this view only.
 *
 * @example
 * Input: Four cards, total=7, max_results=3, first page
 * Output: Three visible cards from four products and seven matching variants.
 *
 * @example
 * Input: Same response with show-all enabled
 * Output: All four cards in their existing order.
 */
function Products({ data }) {
  const [page, setPage] = useState(0);
  const [all, setAll] = useState(false);
  const top = useRef(null);
  const { size, count, pages, start, end, items } = productPage(
    data.results,
    page,
    all,
    data.settings?.max_results,
  );
  /**
   * Change the visible page and show-all mode together so switching views does not require new
   * server data. Scroll back to the results after navigation.
   *
   * @example
   * Input: go(1) with page size 3 and six products
   * Output: Returns undefined. The next render shows products 4 through 6.
   *
   * @example
   * Input: go(0, true)
   * Output: Returns undefined. The next render shows every product.
   */
  function go(next, showAll = false) {
    setPage(next);
    setAll(showAll);
    requestAnimationFrame(() => top.current?.scrollIntoView({ block: 'start' }));
  }
  return (
    <div ref={top} className="products">
      {data.summary && <p aria-live="polite">{data.summary}</p>}
      {!data.summary && (
        <p>
          <b>
            {count} {count === 1 ? 'product' : 'products'}
          </b>{' '}
          · {data.total} matching {data.total === 1 ? 'variant' : 'variants'} in stock
        </p>
      )}
      {count > size && (
        <div className="range">
          Showing {start + 1}–{end} of {count}
          <button onClick={() => go(0, !all)}>{all ? 'Show pages' : 'Show all results'}</button>
        </div>
      )}
      {items.map((item) => (
        <Offer key={item.productId} item={item} />
      ))}
      {!all && pages > 1 && (
        <nav aria-label="Product pages">
          <button disabled={page === 0} onClick={() => go(page - 1)}>
            ← Previous
          </button>
          <label>
            Page{' '}
            <select
              aria-label="Page number"
              value={page}
              onChange={(e) => go(Number(e.target.value))}
            >
              {Array.from({ length: pages }, (_, i) => (
                <option key={i} value={i}>
                  {i + 1}
                </option>
              ))}
            </select>{' '}
            of {pages}
          </label>
          <button disabled={page === pages - 1} onClick={() => go(page + 1)}>
            Next →
          </button>
        </nav>
      )}
    </div>
  );
}
/**
 * Own the in-memory conversation, draft text and pending state for this browser tab. A fresh
 * mount begins without a saved search.
 *
 * Flow: A prompt or form submission calls submit. Completed turns display Chips and Answer.
 * Editing repopulates the input and Clear removes conversation context.
 *
 * @example
 * Input: Fresh mount with no turns
 * Output: Shopping prompts and an empty input.
 *
 * @example
 * Input: One completed product turn
 * Output: The shopper message and corresponding answer with controls for the next turn.
 */
function App() {
  const [turns, setTurns] = useState([]),
    [draft, setDraft] = useState(''),
    [pending, setPending] = useState(false);
  const input = useRef(),
    feed = useRef();
  useEffect(() => {
    feed.current.lastElementChild?.scrollIntoView({ block: 'start' });
  }, [turns, pending]);
  /**
   * Copy a previous question into the input and focus it. The shopper can make changes before
   * triggering another model call.
   *
   * @example
   * Input: edit("navy shirt")
   * Output: Draft becomes "navy shirt" and the input receives focus.
   *
   * @example
   * Input: edit("size XL") while another draft is present
   * Output: Replaces that draft with "size XL" without submitting.
   */
  function edit(text) {
    setDraft(text);
    input.current.focus();
  }
  /**
   * Submit a single shopper turn and attach either data or an error to the displayed question.
   * Blank input and overlapping submissions are ignored.
   *
   * Flow: Trim the message, append a pending turn and use previousSearch to select context.
   * POST to the grouped search endpoint, decode the reply, replace the pending turn and
   * re-enable input. Network or JSON failures get a connection message.
   *
   * @example
   * Input: submit("  XL  ") after a matched plan Q
   * Output: Sends { message: "XL", previous: Q } and stores the resulting turn.
   *
   * @example
   * Input: submit("   ")
   * Output: Promise<void> without a request or state change.
   */
  async function submit(text) {
    const message = text.trim();
    if (!message || pending) return;
    setPending(true);
    setDraft('');
    const list = [...turns, { message }];
    setTurns(list);
    let reply;
    try {
      const response = await fetch('/api/v1/query/search?view=products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, previous: previousSearch(turns) }),
      });
      const data = await response.json();
      reply = response.ok ? { data } : { error: data.error || 'Request failed.' };
    } catch {
      reply = {
        error:
          'Connection lost. Run npm start in the nushop folder and use the tab it opens. Keep the terminal open.',
      };
    }
    setTurns([...turns, { message, ...reply }]);
    setPending(false);
  }
  return (
    <main>
      <header>
        <span />
        NuShop <i>—</i> Shopping assistant
        {turns.length > 0 && (
          <button
            disabled={pending}
            onClick={() => {
              setTurns([]);
              edit('');
            }}
          >
            <Icon name="clear" />
            Clear
          </button>
        )}
      </header>
      <div className="feed" ref={feed} role="log" aria-live="polite">
        {!turns.length && (
          <div className="intro">
            <div className="logo">
              <Icon name="bag" />
            </div>
            <h1>What are you looking for?</h1>
            <p>Search for clothing or ask about a store policy.</p>
            <h3>Try a question</h3>
            {prompts.map(([icon, title, text]) => (
              <button key={title} onClick={() => submit(text)}>
                <Icon name={icon} />
                <div>
                  <b>{title}</b>
                  {text}
                </div>
                <Icon name="arrow" />
              </button>
            ))}
          </div>
        )}
        {turns.map(({ message, data, error }, i) => (
          <div className="turn" key={i}>
            <div className="bubble">{message}</div>
            {data ? (
              <>
                <Chips data={data} />
                <Answer data={data} />
              </>
            ) : error ? (
              <aside className="notice">{error}</aside>
            ) : (
              <p role="status">Checking your request…</p>
            )}
            {(data || error) && (
              <footer>
                <button onClick={() => edit(message)}>Edit question</button>
                {data && data.settings?.show_reasoning !== false && (
                  <details>
                    <summary>View JSON</summary>
                    <pre>{JSON.stringify(data, null, 2)}</pre>
                  </details>
                )}
              </footer>
            )}
          </div>
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit(draft);
        }}
      >
        <div>
          <input
            ref={input}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            aria-label="Ask NuShop"
            placeholder="Ask NuShop a question…"
            maxLength={2000}
          />
          <button disabled={!draft.trim() || pending} aria-label="Send question">
            <Icon name="send" />
          </button>
        </div>
        <label>Refine by colour, size or budget. Clear starts a new search.</label>
      </form>
    </main>
  );
}
createRoot(document.getElementById('root')).render(<App />);
