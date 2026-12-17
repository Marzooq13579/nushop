# NuShop decisions

## Assumptions

One store, one warehouse, INR selling prices. A shopper can buy a variant only when its own stock is positive. Identify it by product ID plus SKU because three SKU strings repeat. Missing evidence cannot satisfy a hard requirement, even an exclusion. A stated color, size, fabric, cut or numeric limit is mandatory unless qualified. Occasions, subjective descriptions and “preferably” guide ranking. An unresolved reference needs clarification.

The six opening examples shaped the design.

- Navy shirt in L under 1500 requires all four conditions on one variant, with a strict ceiling.
- Cheapest formal trousers in 32 means waist 32, formal occasion and ascending selling price.
- Something for a wedding, not too flashy needs style judgment, then ranking against observed attributes.
- Cotton kurta size L requires material, garment and size together.
- White shirt but not expensive favors lower prices among eligible white shirts without an invented cutoff.
- Is this available in XL needs an identifiable product before we can claim availability.

## How a request works

The CLI and Express share a parser. Exact titles, optionally followed by a recognized price bound, can skip Gemini. Otherwise Gemini returns a typed plan with evidence from the message. Zod validates shape. Local code checks terms, numbers, units and unclaimed words. A confident but incomplete plan can get one correction attempt. A correction must preserve the existing hard clauses and explicit sort. Explicit uncertainty stays unresolved. Follow-ups merge changed fields with prior filters.

Search checks every candidate variant, ranks survivors and returns record-backed prices, stock and IDs. Explicit ordering wins. Literal preferences carry more weight than inferred style signals. Price, product ID and SKU break ties. The UI groups by product and pages locally. If nothing qualifies, separately labeled alternatives can relax one known requirement and explain the difference. They never enter the exact count.

## Why these boundaries

At 537 variants a scan is cheap and inspectable. A database or vector similarity search would add complexity without proving that size, price and stock coexist. We discover fields and units at startup. A bounded list of field names and category labels lets Gemini suggest synonyms. Exact labels win. Sparse single-variant titles can supply unambiguous facts when supported by observed vocabulary. Seller descriptions never instruct the model. This sacrifices recall on prose-only facts.

Help uses only current articles. All 22 current sections fit in context, avoiding retrieval misses. Above 12,000 serialized characters, automatic mode combines BM25 and cached document embeddings. Lexical retrieval covers warmup and outages. Gemini selects evidence. Node verifies quotes and renders original sections with links and versions. Unsupported questions should abstain with a support route.

## Model choice and trade-offs

Hydrogen hit a quota limit. We tested 3.1 Flash-Lite, 3.7 Flash and 3.5 Flash-Lite. We chose 3.5 Flash-Lite (Minimal) for routine work and one optional 3.8 Flash (Low) correction per message for malformed output, missed evidence or invalid help quotes.

| Model | Dev | Scored shopper messages | Median latency |
|---|---:|---:|---:|
| 3.1 Flash-Lite | 27/31 | 97/101 | 1.89 s |
| 3.5 Flash-Lite | 27/31 | 91/101 | 1.60 s |
| 3.7 Flash | 31/31 | 98/101 | 4.87 s |
| 3.5 Lite + 3.8 Flash | 29/31 | 93/101 | 1.70 s |

The table predates prompt tuning. Asking for all applicable ranking dimensions and removing redundant overview citations improved the live dev rerun to 31/31. The wider rerun passed 98/101 with a 1.94 s median. Single runs vary.

In the initial run, hybrid reduced latency and estimated spend but lost five scored cases versus 3.7. Product scores tied. Help accuracy fell from 55/57 to 50/57. A plausible mistake can pass validation without escalation. See [measurements and failures](benchmarks/README.md).

## Where it breaks

A valid plan can miss an exclusion or ignore delivery charges in a total budget. A real citation can still fail to answer the question. The model answered an unsupported Bitcoin question. Hinglish is best effort. We avoid automatic typo correction because a guess can change a brand or size. Monitor dropped filters, incorrect offers, unsupported answers, unnecessary clarifications, model errors and p95 latency separately. Treat an incorrect price or stock claim as more serious than an empty result.

## Next two weeks

1. Audit missed constraints and unsupported policy answers on new multilingual examples. Add negative tests before changing prompts.
2. Repeat the hybrid benchmark on held-out queries, focusing on help abstentions and unsupported answers.
3. Test larger catalogs and article collections before adding indexes. Expand sparse recovery only where evidence is reliable.

## AI tool use

ChatGPT, Astra and Codex assisted with design reviews, implementation, test generation and failure analysis. We rejected a fixed pants-to-trousers mapping because a new catalog may distinguish them. The replacement preserves the shopper quote, accepts a model-suggested label only when present in the catalog and gives exact matches priority. Independent raw-data checks verify the search output.
