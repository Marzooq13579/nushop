# NuShop decisions

## 1. Assumptions

I treat the catalog as a single inventory snapshot. A shopper asking for a size wants a purchasable variant in that size. Its own stock must be positive and its INR selling price controls eligibility. Three SKU strings repeat, so I identify offers by product ID and SKU. Missing evidence cannot satisfy a hard filter, even an exclusion.

I treat explicit requirements as filters and subjective language as ranking signals. The model interprets intent and wording. Code checks equality, stock, price boundaries and sort order.

- **Navy shirt in L under 1500.** Check all four conditions on one variant and exclude ₹1,500 itself.
- **Cheapest formal trousers in 32.** Interpret 32 as waist and formal as mandatory, then sort by price.
- **Wedding, nothing too flashy.** Ask the model for style preferences and rank against observed facts.
- **Cotton kurta size L.** Once the fields are identified, equality checks suffice.
- **White shirt, nothing expensive.** Favor cheaper eligible shirts without inventing a price ceiling.
- **Is this available in XL?** Without prior context, ask which item. With an active search, filter its results by size XL.

I would ask the founder whether budgets include delivery and whether shoppers want near misses when size is the only mismatch. Today budgets apply to item price and alternatives explain one changed condition.

## 2. How it works

The CLI and Express share one parser. A known title with an optional recognized price bound can bypass Gemini. Otherwise Gemini proposes a typed plan. Zod checks its shape. Local code verifies quotes, amounts, units and uncovered words, then merges explicit follow-up edits. A broad new occasion starts fresh. Size availability follow-ups retain prior filters and search across matching products. React sends the last usable plan, including an empty search, so a shopper can change one filter without a session database. Refreshing loses that context.

Search filters variants, ranks survivors and groups them into product cards for the UI. Explicit sorting wins. Preference score, price and stable identifiers resolve ties. Only an empty exact set can expose separate alternatives. Local templates change tone and language without rewriting prices or policy quotations.

## 3. Why these boundaries

**Search.** Scanning 537 variants is easy to audit. Product-level similarity can hide a false match. On P-04211, teal S and black XXL are available, but teal XXL has zero stock. A single row must prove every requirement. A database would add setup cost at this size.

**Ingestion.** Startup discovers field names, units and values. A second pass recovers facts from a narrow single-variant title format using that vocabulary. This recovers all 53 sparse examples here. It can miss a new naming convention. Sending only bounded field and category hints keeps seller descriptions out of the prompt and avoids a category-selection call.

**Help.** All 22 current sections fit in context. Above 12,000 serialized characters, auto mode combines BM25 and document embeddings to limit prompt size. Keyword retrieval covers embedding outages. Gemini selects evidence. Node verifies the quotes and returns original sections with source links. Explicit prohibitions support negative answers. Silence about a service calls for abstention.

## 4. Trade-offs

Hydrogen hit a quota limit. After testing 3.1 Flash-Lite, 3.7 Flash and 3.5 Flash-Lite, I chose **3.5 Flash-Lite at Minimal** with one **3.8 Flash at Low** correction for malformed output, missed terms or invalid evidence. A repair must preserve existing hard clauses and explicit sort. Provider outages do not trigger escalation.

The tuned hybrid and 3.7 each passed 98/101 scored shopper cases in separate runs. Median latency was 1.94 versus 4.87 seconds. Estimated suite cost was $0.206 versus $0.409. These are single-run estimates based on tokens. The [benchmark history](benchmarks/README.md) includes earlier misses.

The compromise I am least comfortable with is that a plausible but irrelevant quote can pass validation. The model answered an unsupported Bitcoin question. A shopper could rely on a payment option the store never promised.

## 5. Where it breaks and what to monitor

A full dev run passed 28/31 on the first attempt. Three provider errors passed on sequential retry with both chains replayed. Separately, a Hinglish price was correctly extracted but rejected locally. I updated suffix validation and clarified repeated filters and negative policy evidence. A later replay exposed missing conversational wording in the model output. The validator now tolerates common Hinglish particles unless protected by catalog evidence. All five messages passed in sequence. The wider benchmark predates these fixes.

I avoid automatic typo correction because a guess can change a brand or size. Track wrong offers and unsupported claims separately from empty results and unnecessary clarifications. Audit missed exclusions by language. Measure first-attempt provider failures, repair rate, p95 latency and token usage independently of successful retries.

## 6. Next two weeks

1. **Protect shopper trust.** Test unsupported payment methods and exclusions on unseen queries. A false promise is more harmful than a clarification.
2. **Measure reliability.** Repeat multilingual and multi-turn evaluations with first-attempt and retry outcomes separated. Use the results to prioritize fixes.
3. **Test scale.** Profile larger catalogs and longer articles before investing in indexes or finer document splitting.

## AI tool use

I used ChatGPT with GPT-6.3 Astra to review the architecture and challenge my assumptions about catalog ingestion. I used Codex with GPT-6.3 Astra in Light mode to implement changes, write tests and investigate failures.

During testing, I found that a rule Codex added always asked which item the shopper meant by “Is this available in XL?” even after a white-shirt search. That interrupted the conversation and the next search lost the size. I had Codex remove the forced clarification and add a regression test. With an active search, XL now narrows the results to three in-stock white shirts in this example. Without context, the assistant still asks for clarification.
