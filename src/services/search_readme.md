# How NuShop searches the catalog

**One in-stock SKU must satisfy every mandatory condition.** A shirt available in navy M and black L cannot satisfy “navy in L”. The engine never combines facts from two variants.

[search.ts](./search.ts) receives a structured plan from [response.ts](./response.ts). It runs locally without calling Gemini. Start at the exported `search()` function. The other functions are internal helpers.

## Follow one request

> Navy shirts in L under ₹1,500, cheapest first.

Imagine one shirt, P1, with these variants. All have stock except E.

| SKU | Color | Size | Price | Decision |
|---|---|---|---:|---|
| A | Navy | L | ₹1,200 | Exact match |
| B | Navy | L | ₹1,100 | Exact match, ranked first |
| C | Navy | XL | ₹1,000 | Fails size only |
| D | Navy | L | ₹1,500 | Fails the strict price limit |
| E | Navy | L | ₹900 | Skipped because stock is zero |
| F | Black | XL | ₹800 | Discarded after two failures |

Calling `search(plan, index, 'products')` returns the following fields, abbreviated for clarity.

```json
{
  "status": "matched",
  "total": 2,
  "results": [
    { "productId": "P1", "sku": "B", "price": 1100, "matchingSkus": ["B", "A"] }
  ],
  "alternatives": [],
  "message": null
}
```

**Why two matches but one card?** `total` counts matching SKUs. Grouping displays one card per product, led by its highest-ranked SKU. The full card also records why C and D missed in `closeVariants`. Top-level `alternatives` stays empty because exact matches exist.

## Functions in execution order

A `row` is one product and one of its variants, written as `{ p, v }`. A `hit` adds a ranking score. A `clause` is one mandatory condition, such as price below 1500.

### 1. Prepare the search

| Function | Example input | Output and purpose |
|---|---|---|
| `search(input, index, limit, maxResults)` | The plan above, P1's catalog, `'products'`, `3` | Resolves categories, checks intent, filters, ranks and returns the response above. An eligible exact-title clause at the start narrows the scan through the title index. |
| `validate(clause, index)` | Price < 1500 | Returns `undefined` on success. An unknown field returns `unsupported`. Conflicting field types or ambiguous units can return `clarify`. |
| `number(s)` | `"Rs. 1,500"` | Returns numeric `1500`. Removes a recognized currency prefix and commas before conversion. |
| `compile(clause, index)` | Price clause with `op: "lt"`, `terms: ["1500"]` | Returns `{ field: "price", test }`. The function remembers the operator and normalized terms so the engine can reuse it for every row. |
| `ranker(query, index)` | “Cheapest first” with no soft preferences | Returns `{ score, cheap: false }`. Explicit price sorting comes from `query.sort`. A lower-price signal tied to an “affordable” preference sets `cheap: true`. |

**Where verification ends.** [verify()](./evidence.ts) checks whether the shopper said “under 1500”. `validate()` checks whether the field supports that comparison. `test()` checks whether an actual SKU costs less than 1500.

### 2. Check each in-stock variant

| Function | Example input | Output and purpose |
|---|---|---|
| `read(row, field, index, unit)` | B and `"price"`, then B and `"size"` | Returns `1100` and `"L"`. Reads built-in fields, variant options, product attributes or eligible inferred values. Missing or ambiguous facts can return `undefined`. |
| `test(row)` inside `compile()` | Run the compiled price check on B and D | B returns `true`. D returns `false` because 1500 is exactly the excluded boundary. |
| `score(row)` inside `ranker()` | B with no preferences | Returns `0`. With “preferably navy” and a literal navy match, the score is `3`. Scores change order only. |
| `difference(row, failed)` | D and the index of the failed price clause | Returns `{ field: "price", distance: 0, reason: "Exactly ₹1,500 instead of under ₹1,500" }`. Distance zero can still fail a strict limit. |

The checks use **AND across clauses**. Within one clause, `anyOf` accepts any listed value and `noneOf` rejects listed values. A missing value fails even an exclusion. For example, unknown material cannot prove “no cotton”. Material exclusions also check individual words in blends.

The scan uses one variable, `failed`, to decide what happens next.

| Value | Meaning | Next step |
|---|---|---|
| `-1` | Every check passed | Add the scored row to `hits`. |
| `0` or greater | Index of the one failed clause | Ask `difference()` whether the mismatch can be explained. |
| `-2` | A second check failed | Stop checking this SKU and discard it. |

### 3. Rank and format the results

| Function | Example input | Output and purpose |
|---|---|---|
| `compare(a, b)` | A and B, cheapest first | Returns `1200 - 1100 = 100`. A positive result puts B first. |
| `present(row, index)` | B | Builds the public variant record with product ID, SKU, title, price, stock, options, common fields and recovered facts. |
| `card(hit)` | B | Adds `closeVariants` to the variant record. In this example C has a size mismatch and D has a price mismatch. |
| `groupProducts()` | Reads sorted hits B and A from the surrounding function | Returns one P1 card with `sku: "B"` and `matchingSkus: ["B", "A"]`. |
| `rank(field)` inside the alternatives sort | `"color"`, `"price"`, `"size"`, `"material"` | Returns `0`, `1`, `2`, `3` respectively. Lower values appear first. All other eligible fields share priority 3. |

**Scoring.** For each distinct preference, a literal match earns 3 points. Otherwise a positive signal earns 1. An avoided value subtracts 1. Signals count only if linked to an actual preference. Multiple positive signals for the same preference earn at most one signal point.

**Sorting.** Explicit price ordering comes first. A lower-price signal also puts cheaper items first unless descending price was requested. Otherwise the highest score wins. Remaining ties use lower price, product ID and SKU in that order.

## What if nothing matches?

Change the example budget to **under ₹1,100**. B now fails just the price check, while C fails just the size check. The engine returns `status: "empty"`, `total: 0`, `results: []` and these alternatives in order.

| SKU | Relaxed field | Why it appears |
|---|---|---|
| B | Price | Exactly ₹1,100. It is closer to the limit than A or D. |
| C | Size | XL instead of L. Its ₹1,000 price is within budget. |

The engine keeps the best candidate per relaxed field. It prefers the smallest price gap and breaks ties with `compare()`. Eligible relaxations include numeric price bounds and known string choices such as color, size or brand. Missing facts, exclusions, category changes and sold-out SKUs never qualify. An alternative has an empty `matchingSkus` list and explains the change in `reason`.

## Quick reference for callers

| Input | Result |
|---|---|
| Unresolved requirement, unclear reference or empty shopping plan | `clarify` |
| Help question with no unresolved reference or requirement | [answerHelp()](./help.ts) returns `answered` or `abstained` |
| Unrelated request | `out_of_scope` |
| Unsupported filter | `unsupported`, with the field name |
| Valid search with hits | `matched` |
| Valid search without hits | `empty`, possibly with alternatives |

**Result limits.** A numeric `limit` caps returned variants without changing `total`. With no limit, ordinary searches use `maxResults` (default 3), while a title-only lookup returns every matching variant. The `'products'` mode groups all exact hits. Alternatives are capped separately by `maxResults`.
