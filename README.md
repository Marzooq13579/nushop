# NuShop

A clothing assistant with optional follow-up searches using Node.js 24, TypeScript, Express and Gemini. Each request produces JSON. Catalog rows and seller descriptions stay local. Gemini receives the question, up to 80 field names and 64 leaf category labels, and prior search filters when present. For help requests it also receives current policy sections. Keep this project private.

## Architecture

```mermaid
flowchart TD
    UI[React] --> API[Express API]
    API --> Q[Query service]
    CLI[Node CLI] --> Q
    Q -->|Exact title| S[Variant search]
    Q -->|Natural language| G[Gemini 3.5 Flash-Lite]
    G --> V{Validate plan and evidence}
    V -->|One correction| F[Gemini 3.8 Flash]
    F -->|Corrected plan| V
    V -->|Product filters| S
    C[(In-memory catalog)] --> S
    V -->|Help intent| H[Retrieve policy sections]
    D[(Current help documents)] --> H
    H --> E[Gemini selects quotes]
    E --> A[Verify sources and quotes]
    S --> R[Ranked products or alternatives]
    A -.->|Invalid quote, if budget remains| F
    F -.->|Recheck corrected quotes| A
    A --> B[Cited answer or abstention]
    V -->|Unresolved request| X[Ask for clarification]
    R --> P[Response formatter]
    B --> P
    X --> P
    Y[assistant_config.yaml] --> P
```

- **Startup** loads the catalog and current help articles into memory. The catalog supplies field names, options and units. Larger help collections can use keyword and embedding retrieval.
- **Interpretation** combines the shopper message with optional prior filters. Zod validates the response shape. Evidence checks catch missed constraints or invalid quotes. Both paths share a budget of one fallback call per message.
- **Search** checks every hard filter, price and stock against the same variant. Preferences affect ranking. The API groups matches by product for React, which paginates locally. If nothing qualifies, alternatives explain which filter changed.
- **Help** returns verified passages with citations. Missing evidence leads to abstention.

## Assistant configuration

Edit [assistant_config.yaml](assistant_config.yaml) and restart the server. The CLI reloads the file on each invocation. Invalid fields and unsupported values fail at startup.

| Setting | Default | Options and effect |
|---|---|---|
| `persona` | `warm_helpful` | Use `brisk_minimal` to skip conversational introductions. |
| `language` | `en` | `hi` for Hindi or `hinglish` for Romanized Hindi and English. |
| `verbosity` | `normal` | `terse` gives the outcome. `detailed` adds context or guidance. |
| `max_results` | 3 | 1 to 100 offers for regular searches, or products per UI page. Exact-title lookups retain all available variants. |
| `currency` | `INR` | The catalog contains rupee prices. Other currencies are rejected to prevent mislabeling. |
| `show_reasoning` | true | Set to false to hide filter chips, the JSON inspector and CLI query metadata. The API retains the parsed plan for follow-ups. |

Templates format the assistant's summaries without additional model calls. Product names, catalog values, quoted policy text and citations retain their original wording. Interface controls and technical details remain in English. Presentation settings never enter Gemini prompts or change variant eligibility or ranking.

## Quick start

From the extracted directory containing package.json, run these commands with Node 24 and npm. The offline checks require no credentials. Installation requires npm registry access or a populated cache.

```sh
npm ci
npm run eval
npm test
npm run lint:check
```

For live requests copy `.env.example` to `.env` (PowerShell `Copy-Item .env.example .env`, macOS/Linux `cp .env.example .env`). Choose one authentication method.

- For the Gemini Developer API set `GEMINI_API_KEY`. A nonblank key takes priority.
- For Vertex AI leave that key empty, unset `GOOGLE_API_KEY`, set `GOOGLE_CLOUD_PROJECT` to a project with model access and run `gcloud auth application-default login` if needed. The default location is global.

Use your own credentials. Never commit .env. Calls can incur charges. Defaults are `GEMINI_MODEL=gemini-3.5-flash-lite` (Minimal) and `GEMINI_FALLBACK_MODEL=gemini-3.8-flash` (Low). Search normally needs one extraction request. Help adds evidence selection. One extra Flash call per message can correct malformed output, missed terms in a confident plan or invalid policy evidence. Genuine ambiguity, explicit abstentions and service outages do not trigger escalation. Requests have a 30-second timeout within a 60-second overall deadline.

```sh
npm run ask -- "navy shirt in L under 1500"
npm run ask -- "cheapest formal trousers in 32"
npm run ask -- "is delivery free and can I exchange sizes?"
npm run parse -- "cotton kurta size L"
npm run catalog
npm start
```

For the bundled catalog the first request should return `empty`, total 0, with close matches listed separately. The second should return six matches starting at ₹1,550. The third should cite HC-001 and HC-014. Parse returns the verified plan alone. Catalog prints local ingestion statistics. Use `npm run lint` to format and type-check.

The CLI also reads one message per stdin line. It skips comments and blank lines and strips the supplied chain prefix. Consecutive chain-prefixed messages share filters. A blank line resets them. On failure it writes a safe diagnostic to stderr and exits nonzero.

## React shopping assistant

After setting up credentials, run `npm start` and keep the terminal open. The browser opens automatically at the printed URL. If the configured port is busy, the server picks an available port. Press Ctrl+C to stop. Set BROWSER=none to skip browser launch. Express serves the bundled React client and the API on the same port. Use a sample question or type one and press Enter. Edit question copies the original message into the input. View JSON shows the full API response. Clear resets the local conversation. A refinement can replace a field, change a bound, add exclusions or update sorting. Removing constraints needs clarification. A new garment query starts fresh. Exact product titles bypass Gemini and show all in-stock variants sharing that name. A recognized price bound after the exact title also works locally. Other questions use Gemini. Click a product card to inspect its own variants, including sold-out sizes, without another model call.

The UI follows the page 8 and 9 mockups. Product icons stand in for unavailable catalog photos. Empty searches can offer by default up to three separately labelled close matches, each missing one requirement. The browser keeps history only in memory. Credentials stay server-side. After editing client files, run `npm run build` and refresh.

## HTTP and execution

The server listens on 127.0.0.1 port 3000 by default. GET `/health` checks the process. POST `{"message":"cotton kurta size L"}` as application/json to `/api/v1/query/parse` or `/api/v1/query/search`. Invalid input returns 400, oversized JSON 413, malformed provider output 502 and unavailable credentials, timeouts or quota failures 503.

The search response includes the interpreted query, status, exact total, by default up to three original variant offers for regular searches (all available variants for exact titles) and a message. Hard clauses combine with AND. Within a clause anyOf accepts alternatives and noneOf excludes them. Offers include original options and any facts recovered from the title. Only an empty search can populate alternatives. Each alternative names the relaxed field and explains the difference. Help responses include citations. Status distinguishes matched, empty, clarify, unsupported, answered, abstained and out_of_scope.

To try a replacement catalog set `CATALOG_PATH` to a JSON file with the supplied nested structure and restart. Field names, values and units are discovered locally. The evaluation fixtures refer to the original data, so run the checks without an override.

For grouped results, use POST `/api/v1/query/search?view=products`. The browser receives one card per product with its highest-ranked qualifying variant and all matching SKUs. Pages show three products by default. Changing pages or choosing Show all results reuses that response. The total counts matching variants. Send the last returned query as the optional previous field for supported refinements.

Run `npm run eval:live` to exercise all 31 supplied messages through Express. This uses billable requests. Hybrid passed 31/31 in one live rerun after prompt tuning, up from 29/31. These development examples informed the prompts. Live results can vary.

## Results and limits

- The bundled data contains 155 products, 537 variants and 534 distinct SKU strings. 436 variants have positive stock. All 53 sparse products match the separate labels in eval/sparse.csv.
- The offline grid passed 306/306 combinations of 17 color choices including an absent label, six sizes and three strict price ceilings (₹1,000, ₹1,500 and ₹2,500). 155 queries had zero matches. The independent raw-data check counted 445 qualifying occurrences across 260 distinct product/SKU pairs and 321 displayed offers across all top threes. It checks full membership, order, options, price, stock, totals and separation of exact results and one-constraint alternatives.
- Scripted extraction passed 25 standalone examples, six individual chain turns and 20 additional checks. These inject plans and policy evidence at the provider boundary. They verify execution, not the model’s choice of evidence. The six turns exercise two contextual chains. The separate test suite has 74 tests covering the HTTP and CLI paths, failure handling, changed catalogs, help documents and both provider configurations.
- The latest hybrid shopper run passed 43/44 product and 55/57 help checks. See [model performance](benchmarks/README.md) for the misses.

See [model performance](benchmarks/README.md), [design decisions](DECISIONS.md). The live runs used Google Cloud ADC. The API-key path was tested with a stub.

## Assignment coverage

| Phase | Implementation and evidence |
|---|---|
| 0 · Inspect data | `npm run catalog` and the six examples in DECISIONS.md |
| 1 · Understand | `npm run parse -- "cotton kurta size L"` prints the typed plan |
| 2 · Search | Same-variant filtering, sparse title evidence, ranking and separate close matches |
| 3 · Help | Current sections, source links, version and an abstention route. Relevance and coverage can still fail. |
| 4 · Evaluation | `npm run eval` compares against an independent oracle. The live suite tests interpretation. |
| 5 · Decisions | Assumptions, alternatives, limitations, priorities and AI use in DECISIONS.md |

Six of eight bonuses are implemented, including configurable responses, follow-ups, seller-copy isolation, regression checks, the React UI and unrelated-message handling. Docker is omitted. Performance measurement is partial because token counts and latency were measured but cost was estimated.

## Help retrieval

Set HELP_RETRIEVAL_MODE in .env and restart. The default auto sends all current sections to the evidence selector up to 12,000 serialized characters. Above that heuristic it uses hybrid retrieval. Force full, lexical or hybrid to compare. Product matching is unchanged.

Hybrid embeds each current heading with its title and body using gemini-embedding-001 (768 dimensions) through the existing Google credentials. HELP_EMBEDDING_LOCATION optionally overrides the Cloud location. The server builds in the background and uses BM25 during warmup. The CLI waits for the index. A local .cache/help-embeddings.json stores document vectors by content and model hash across restarts. Changed sections are re-embedded. Queries are never cached. Hybrid adds one embedding request per routed help query and may incur Google charges. Failures trigger lexical fallback for 60 seconds.

The top 12 BM25 and cosine results contribute reciprocal ranks (offset 60). Up to six sections go to the evidence selector. Only supplied keys and verified quotes can be used. Retrieval can miss exceptions or multi-part evidence. The limit counts sections, so very long individual sections still need splitting. Ranking scans memory linearly before sorting.

Run node eval/retrieval.ts for offline BM25 or node --env-file-if-exists=.env eval/retrieval.ts --hybrid for a live comparison. The latter sends current help sections and test questions to Google and rejects fallback results. The 12-question sample measures candidate recall and complete evidence coverage, not final answer accuracy.
