# How NuShop verifies a shopper’s request

[evidence.ts](./evidence.ts) answers two questions. **Did the shopper say what Gemini extracted? Did Gemini miss anything important?** It checks the current message before [refine.ts](./refine.ts) merges previous filters.

## Quick guide to 20 cases handled by verify()

Read each row from left to right. The shopper's message and Gemini's draft are the two inputs. The output column shows the relevant part of the returned plan. Each example was checked against the current catalog.

**How to read the output** — An array shows the exact value of `unresolved`. A nonempty array flags a problem even if the draft still contains the disputed clause. When the output shows a corrected filter or a retained filter, `unresolved` is empty unless shown otherwise.

### Are the words and numbers supported?

| # | Shopper message | Gemini draft, abbreviated | Output from verify() | What happened |
|---|---|---|---|---|
| 1 | Black shirts | Blue shirts, quoting “blue” | `["blue","black"]` | “Blue” has no evidence and “black” was missed. |
| 2 | Black cotton shirts | Black shirts | `["cotton"]` | The material was dropped. |
| 3 | Under 1500 | Price ≤ 1500 | `lt 1500` | “Under” excludes 1500. |
| 4 | 1500 or less | Price < 1500 | `lte 1500` | “Or less” includes 1500. |
| 5 | Between 1000 and 2000 | Price > 1000 and < 2000 | `gte 1000`, `lte 2000` | Both clauses quote the full range. Both endpoints become inclusive. |
| 6 | Above 2000 and under 1500 | Price > 2000 and < 1500 | `["under 1500"]` | The second limit makes the range impossible. |
| 7 | Under 1.5k | Price < “1.5k” | `lt 1500` | Expands the shorthand by multiplying by 1,000. |
| 8 | Under Rs 1,500 | Term “1500”, unit “Rs” | `terms: ["1,500"]`, `unit: "INR"` | Restores the quoted number format and standardizes the currency. |
| 9 | Shirts not striped | Shirts with pattern `anyOf ["striped"]` | `["striped"]` | The inclusion conflicts with “not”. The verifier flags it instead of guessing a replacement. |
| 10 | Black or navy | One color clause with both terms | `anyOf ["black","navy"]` | Both sides of “or” belong to the same clause. Either color qualifies. |

### Did the draft use each word correctly?

| # | Shopper message | Gemini draft, abbreviated | Output from verify() | What happened |
|---|---|---|---|---|
| 11 | Waist 32 inches | Waist 32 cm | `unit: "inches"`, `["cm"]` | Restores the stated unit and still flags the mismatch. No conversion occurs. |
| 12 | Shirts | Shirts, cheapest first, no sort quote | `["sort"]` | No words support the requested ordering. |
| 13 | Shirts | Shirts, preferably cotton | `["cotton"]` | The preference is absent from the message. |
| 14 | Cotton shirts | Shirts, with “cotton” in `framing` | `["cotton"]` | A known material cannot be hidden as conversational filler. |
| 15 | Black shirts | Intent `help` with a black filter | `["conflicting intent"]` | The help intent conflicts with a shopping filter. The product scan stops here. |
| 16 | Black shirts | Shirts, color black and material black | `["black"]` | Two filters tried to use the same occurrence of “black”. |
| 17 | Black shirts | Color black only | Adds `category: shirts` | The remaining word matches an unambiguous catalog category, so the verifier recovers it. |
| 18 | Waist 32 | Inseam 32, quoting “waist 32” | `["32","waist"]` | The number follows a different field label. The verifier leaves the mismatch unresolved. |
| 19 | Between 1000 and 2000 | Only ≥ 1000, quoting the full range | `["range","2000"]` | The second endpoint is missing and its number is unused. |
| 20 | Breathable shirts | Shirts only | `["breathable"]` | The final scan catches an unexplained word without guessing which field it belongs to. |

**What happens next?** A clean plan can proceed to category resolution and search. For eligible gaps, the Gemini provider can try one repair and verify it again. If the issue remains, the backend can ask for clarification. A clean result alone says nothing about stock or availability.

## Walk through one request

> Black cotton shirts under 1500

Suppose Gemini misses “cotton” and interprets “under” as “up to”. Both mistakes can pass schema validation. Here is a runnable example from the services folder using the actual query shape.

```ts
import { verify } from './evidence.ts'

const result = verify('Black cotton shirts under 1500', {
  intent: 'product_search',
  hard: [
    { field: 'color', op: 'anyOf', terms: ['black'], quote: 'black', unit: null },
    { field: 'category', op: 'anyOf', terms: ['shirts'], quote: 'shirts', unit: null },
    { field: 'price', op: 'lte', terms: ['1500'], quote: 'under 1500', unit: null }
  ],
  preferences: [], sort: 'relevance', sortQuote: null,
  reference: null, unresolved: []
})

console.log(result.hard[2].op) // 'lt'
console.log(result.unresolved) // ['cotton']
```

Here’s how the verifier accounts for each word. Positions start at zero.

| Position | Token | What happens |
|---|---|---|
| 0 | black | The color clause claims this word. |
| 1 | cotton | No clause covers it. The final scan flags it. |
| 2 | shirts | The category clause claims this word. |
| 3 | under | The wording establishes a strict upper bound. |
| 4 | 1500 | The number matches the quoted price. |

**Why correct one mistake and flag the other?** “Under” gives an exact rule, so the verifier changes `lte` to `lt`. The missing word needs interpretation, so it goes into `unresolved`. The verifier itself makes no Gemini calls.

## Which function runs when?

1. **Before Gemini**, [titleQuery()](./query.ts) can recognize a catalog title. If words follow the title, it calls `priceSuffix()` on those words. A supported price lets it finish locally. Otherwise the normal interpretation path remains available.
2. **After Gemini**, [the provider](../providers/gemini.ts) can call `verify()` on a cloned draft. If it finds missing evidence, it may ask the fallback model for one repair and check the candidate again.
3. **Before search**, [parseQuery()](./query.ts) verifies the interpreted edit, resolves categories and merges valid follow-ups. Unresolved requirements can lead to clarification.

## Function reference

Only `priceSuffix()` and `verify()` are exported. The other helpers run internally. Examples below show return values or changes to the verifier’s working state.

### Reading the message

| Function | Example input | Output or effect |
|---|---|---|
| `tokens(s)` | `"Black shirts, under 1,500"` | `["black", "shirts", "under", "1,500"]`. Normalizes text while preserving grouped numbers. |
| `priceSuffix(text)` | `"under 1500"` | A price clause with `op: "lt"`, `terms: ["1500"]`, the original quote and a null unit. Extra filters such as `"in XL under 1500"` return `undefined`. |
| `priceSuffixBound(words, stop)` | `(["1500", "or", "less"], 1)` | `{ op: "lte", end: 3 }`. Reads a comparison **after** the number, including supported phrases like “tak” and “se kam”. |
| `verify(message, q, index)` | The message and draft above, with the current catalog by default | Returns the checked plan with corrected clauses, filtered framing and unique unresolved issues. |

### Helpers inside verify()

The first four examples use the five-token message above.

| Helper | Example input | Output or effect |
|---|---|---|
| `locate(part, start, end, free)` | `locate(["under", "1500"])` | Returns `3`, or `-1` for a missing phrase. Optional bounds restrict the search. `free=true` requires unused positions. |
| `mark(a, b)` | `mark(3, 5)` | Adds positions 3 and 4 to `used`. The end position is excluded. |
| `flag(s)` | `flag("cotton")` twice | Adds one entry to the `flags` Set, later returned as `unresolved`. |
| `isField(w)` | `isField("price")` | Returns `true` for recognized field names, including fields discovered during ingestion. |
| `protectedWord(w)` | `protectedWord("1500")` | Returns `true`. Numbers, negations, catalog values and other meaningful words cannot be hidden as filler. |
| `claim(text, framing)` | `claim("preferably black")` in “shirts preferably black” | Marks the unused phrase if valid. With `claim("1500", true)`, it flags the protected number instead. |
| `isConnector(word)` | `isConnector("and")` | Returns `true`. Ordinary linking words can remain unused. Some Hindi and Hinglish fillers are allowed when unprotected. |

## More examples for each function

### Parsing words and prices

| Call | Result |
|---|---|
| `tokens("Waist 32, price <= 1,500")` | `["waist", "32", "price", "<=", "1,500"]` |
| `tokens("XL or XL?")` | `["xl", "or", "xl"]`. Repeated words have separate positions. |
| `priceSuffix("up to 1500")` | Price clause with `op: "lte"` and `terms: ["1500"]`. Exactly 1500 qualifies. |
| `priceSuffix("above 500")` | Price clause with `op: "gt"` and `terms: ["500"]`. Exactly 500 fails. |
| `priceSuffix("cheap")` | `undefined`. There is no numeric limit to extract. |
| `priceSuffixBound(["1000", "rupaye", "se", "kam"], 1)` | `{ op: "lt", end: 4 }`. It skips the currency word. |
| `priceSuffixBound(["750", "or", "more"], 1)` | `{ op: "gte", end: 3 }`. The end index is exclusive. |
| `priceSuffixBound(["750", "shirts"], 1)` | `undefined`. No comparison follows the number. |

### How verify() handles different drafts

Each row shows the relevant part of a Gemini draft and the resulting fields. Assume the quotes and terms match the message unless the row says otherwise.

| Message | Gemini draft | Verified result |
|---|---|---|
| “Black shirts” | Color black and category shirts | `unresolved: []`. Both words are covered. |
| “Black shirts” | Color blue with quote “blue”, category shirts | `unresolved: ["blue", "black"]`. The quote is absent and the actual color was missed. |
| “Shirts up to 1500” | Category shirts and price `lt` | Price becomes `lte`, with `unresolved: []`. |
| “Shirts not striped” | Category shirts and pattern `anyOf` with quote “not striped” | `unresolved: ["striped"]`. The operator conflicts with the negation. |

### Tracking words inside verify()

Use `["black", "or", "black", "shirts"]` for the examples below. Start each row with empty tracking state unless stated otherwise.

| Helper calls | Result or change in state |
|---|---|
| `locate(["black"])` then `locate(["black"], 1)` | Returns `0` then `2`. Starting at position 1 skips the first occurrence. |
| `mark(0, 1)` then `locate(["black"], 0, 4, true)` | Returns `2`. The first occurrence is already used. |
| `locate(["black", "shirts"], 0, 3)` | Returns `-1`. The search stops before position 3, so “shirts” is outside the window. |
| `mark(1, 3)` then `mark(2, 4)` | `used` contains `{1, 2, 3}`. Overlapping positions count once. |
| `mark(2, 2)` | `used` stays empty because the interval has zero length. |
| `flag("black")` then `flag("sort")` | Both issues appear in `unresolved` as `["black", "sort"]`. |
| `flag("sort")` when the draft already has `unresolved: ["sort"]` | The final list still contains just `["sort"]`. |

### Deciding which words can be ignored

| Helper | Examples and outcomes |
|---|---|
| `isField()` | `isField("stock")` → `true` because stock is built in. `isField("color")` → `true` in this catalog. `isField("please")` → `false`. |
| `protectedWord()` | `protectedWord("not")` → `true` because dropping it reverses the request. `protectedWord("black")` → `true` because it is a catalog value. `protectedWord("please")` → `false`. |
| `isConnector()` | `isConnector("with")` → `true`. `isConnector("cotton")` → `false`. Unused “cotton” needs an explanation. |

For `claim()`, use “Please show shirts preferably black”. Each row starts with all positions free.

| Call | Effect |
|---|---|
| `claim("please show", true)` | Marks positions 0 and 1 as conversational wording. |
| `claim("preferably black")` | Marks positions 3 and 4 as a preference. |
| `claim("black", true)` | Flags “black”. A known color cannot be treated as filler. |
| `claim("preferably blue")` | Flags “preferably blue” because the phrase is absent. |

## What else does verify() check?

| Check | Example | Outcome |
|---|---|---|
| Intent | Gemini returns `help` with a product filter | Flags `conflicting intent`. Non-product intents skip the product token scan. |
| Quotes and terms | Gemini quotes “blue” for “black shirts” | Flags the missing quote. Each term must also occur inside its quote, in order, at an unused position. |
| Alternatives | “navy or black” | Tracks which clause owns each term in `owners`. An unclaimed “or” linking separate clauses is flagged as `linked alternatives`. |
| Exclusions | “not striped” interpreted as `anyOf` | Flags the mismatch. Also checks supported trailing negations such as “nahi”. |
| Amounts and units | “under 1.5k”, “waist 32 inches” | Expands supported shorthand to 1500. Checks number formatting, currency, field labels and units against the wording. |
| Ranges | “between 500 and 1500” | Uses `ranges` to require both endpoints and sets inclusive bounds. `limits` detects impossible combinations such as “above 2000 and under 1500”. |
| Preferences | “nothing too pricey” | Can restore a missing preference from a price signal when the phrase is present. Removes duplicates of an explicit sort or exclusion. |
| Sorting and framing | Gemini requests `price_asc` without a quote | Flags `sort`. Checks quoted sorting and framing against unused words. Discards framing phrases it cannot locate. |
| Missing category | Only “shirts” remains after other claims | Can restore the category if it uniquely fits the catalog checks. Other unexplained words are flagged. |

## Two details worth remembering

- **The draft can change.** The verifier edits clause fields, operators and terms in place. Use `verify(message, structuredClone(draft))` when you need to preserve the original for comparison.
- **Evidence has limits.** “Olive” may appear in the message even if Gemini assigns it to the wrong field. An empty `unresolved` list means these checks passed. [resolve.ts](./resolve.ts) and [search.ts](./search.ts) still have to resolve categories, validate fields and check actual variants.
