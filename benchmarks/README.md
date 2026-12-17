# NuShop model performance

**Default on 17 December 2026** - `gemini-3.5-flash-lite` (Minimal) handles routine requests. `gemini-3.8-flash` (Low) can correct one detected failure per message. The backend checks evidence and owns inventory, pricing, filtering and sorting.

## Hybrid results

After the latest shopper-feedback fixes, the dev run passed 28/31 on the first attempt. All three provider errors passed on sequential retry, replaying both chains. The wider suite was not rerun after these changes.

The earlier tuned hybrid passed 31/31 dev checks and 98/101 scored shopper checks (43/44 product and 55/57 help). All 28 local checks passed. Another 34 subjective messages were unscored. Nine of 205 calls used Flash. Median latency was 1.94 s and p95 was 4.70 s. Estimated shopper cost was $0.206. There were no provider errors. The model asked for clarification on a Hinglish exclusion, abstained on a human-support request and answered an unsupported Bitcoin question.

## Earlier hybrid run before prompt tuning

One live run passed 29/31 dev checks (misses on wedding discovery and cash on delivery), 43/44 scored product cases and 50/57 help cases. The shopper run also passed 28/28 local checks and left 34 subjective cases for review. There were 8 fallback calls among 202 calls, zero provider errors, 1.70 s median and 5.14 s p95 for model-backed messages. Estimated spend was $0.196 for the shopper run, using $0.75/$3.75 per million input/output tokens for 3.8 and the Lite rates below.

Hybrid scored 93/101 versus 91/101 for 3.5 alone and 98/101 for 3.7. This trades help quality for lower latency and cost. Failures included a Hinglish exclusion, five abstentions, a misclassified return question and an unsupported Bitcoin answer. Explicit abstentions remain final. A valid quote can still be irrelevant. Single runs cannot isolate the effect of routing.

## Historical single-model results

| Measurement | 3.1 Flash-Lite | 3.5 Flash-Lite | 3.7 Flash |
|---|---:|---:|---:|
| Thinking | Minimal | Minimal | Low |
| Supplied dev messages | 27/31 | 27/31 | **31/31** |
| Scored model requests | 97/101 | 91/101 | **98/101** |
| Product checks | 41/44 | 40/44 | **43/44** |
| Help and abstention checks | **56/57** | 51/57 | 55/57 |
| Exact title cases handled locally | 28/28 | 28/28 | 28/28 |
| Unscored review messages | 34 | 34 | 34 |
| Request errors | 0 | 0 | 1 |
| Generation calls, including retries | 203 | 202 | 196 |
| Correction calls | 8 | 7 | 2 |
| Input tokens | 431,276 | 428,712 | 412,169 |
| Output and thinking tokens | 25,225 | 22,263 | 26,600 |
| Median, model-backed messages | 1.89 s | **1.60 s** | 4.87 s |
| p95, model-backed messages | 5.77 s | **2.46 s** | 12.66 s |
| Estimated cost per 163-message suite | $0.146 | $0.184 | $0.409 |
| Estimated mean per shopper message | $0.00089 | $0.00113 | $0.00251 |

The dev suite runs through Express and includes 25 standalone messages plus six turns. The shopper suite runs the same parser and search service directly. It includes 154 scenarios and 163 messages. Its 101 scored model requests exclude 28 local title cases and 34 judgment calls, including follow-ups. We checked product identity, variant facts, known eligible SKUs, constraints, source text, version and URL where applicable. These checks do not prove exhaustive relevance. The two suites overlap, so their scores should stay separate.

The first comparison ran 3.1 and 3.7 concurrently. We ran 3.5 separately with the same cases, prompt, full current help context and three workers. Latency includes extraction, any repair, evidence selection and search. It excludes local-only requests. Each model ran once, so provider load and generation variability matter. These are development measurements, not a held-out accuracy estimate.

We measured elapsed time and API-reported token counts. Costs use [Google Cloud global prices](https://cloud.google.com/model-garden/pricing) per million input/output tokens of $0.25/$1.50, $0.30/$2.50 and $0.75/$3.75 respectively. They exclude the separate dev runs, taxes, unreported usage and billing adjustments. No invoice was available. The 3.7 rate is promotional through December 2026. [Google lists retirement on January 28, 2027](https://docs.cloud.google.com/gemini/platform/models/gemini/3-7-flash).

## What changed the decision

- **3.5 Flash-Lite** missed wedding ranking, added a redundant payment citation and lost a waist refinement followed by beige. On the wider set it asked for clarification on four product requests, including waist plus inseam and descending price. Six support failures included “return window?”, human contact, damaged items and pickup timing. All three separate review chains ran to completion.
- **3.7 Flash** missed a Hinglish exclusion, answered a Bitcoin question that warranted abstention and had one provider error on a COD fee question. A separate retry retrieved the correct ₹29 fee. The original failure remains counted.
- **3.1 Flash-Lite** missed three product messages and the Bitcoin question. On the dev set it treated an embroidery exclusion as a preference. That returned 97 variants instead of the expected 53.
- In manual review, 3.7 respected the stripe exclusion while 3.5 returned 19 variants versus 11 for 3.7. Both overlooked “including delivery” and failed a heavily misspelled shirt request. These cases keep us from claiming universal correctness.

## Reproduce

Configure credentials as described in the [main README](../README.md). Run `npm run eval:live` for the 31 supplied dev checks. Live calls incur charges. For a single-model comparison set both model variables to the same model ID. The separate shopper benchmark used a local verification harness excluded from Git.
