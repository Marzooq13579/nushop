# Product search from message to product cards

> “Navy shirts in L under 1500, cheapest first”

Gemini turns the sentence into filters. Node.js checks which SKUs actually qualify.

## 1. Prepare the catalog once

At startup, `ingest()` validates the catalog, normalizes names and builds in-memory indexes. `fields` records where each field can be found. `axes` identifies which fields vary by SKU for each product. The title index lets the backend recognize exact product names.

## 2. Receive the message

The browser posts the message to `/api/v1/query/search?view=products`. The controller calls `parseQuery()`, which validates the input. An exact catalog title, optionally followed by a supported price limit, can skip Gemini via `titleQuery()`.

## 3. Ask Gemini for a search plan

For our example, `interpret()` sends the shopper’s message, interpretation rules and a JSON response schema. The prompt includes up to 80 field names from `catalog.fields` and 64 category labels from `catalog.leaves`. Gemini uses those hints and its language knowledge to map “Navy” to `color`. The product records, available colors, prices and stock stay on the server.

**Gemini SDK request** for a first turn with the default primary model. `instructions` combines the system prompt with field and category hints. `schema` comes from `z.toJSONSchema(interpretation.required())`.

~~~ts
const request = {
  model: "gemini-3.5-flash-lite",
  contents: "Navy shirts in L under 1500, cheapest first",
  config: {
    abortSignal,
    systemInstruction: instructions,
    responseMimeType: "application/json",
    responseJsonSchema: schema,
    maxOutputTokens: 1252,
    temperature: 1,
    topP: 0.95,
    seed: 42,
    thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL }
  }
}
~~~

Example response with unrelated fields omitted

```json
{
  "intent": "product_search",
  "hard": [
    {"field":"color","op":"anyOf","terms":["Navy"],"quote":"Navy","unit":null},
    {"field":"category","op":"anyOf","terms":["shirts"],"quote":"shirts","unit":null},
    {"field":"size","op":"anyOf","terms":["L"],"quote":"L","unit":null},
    {"field":"price","op":"lt","terms":["1500"],"quote":"under 1500","unit":null}
  ],
  "sort": "price_asc",
  "sortQuote": "cheapest first"
}
```

## 4. Check the interpretation

Zod checks the JSON structure. `verify()` checks the quotes against the message and looks for dropped requirements. If Gemini missed “Navy”, the provider can ask the fallback model to repair the plan once. Unresolved requirements can trigger clarification. `resolveCategories()` maps category wording to the catalog.

For a follow-up like “Actually XL”, Gemini also receives the previous filters, preferences and sort information. It returns only the edit. `refine()` replaces L with XL while keeping navy, shirts, the budget and sorting.

**Follow-up request** using the previous search plan. The SDK still receives a string in `contents`.

~~~ts
const { hard, preferences, sort, sortQuote } = plan
const followUpRequest = {
  ...request,
  contents: JSON.stringify({
    previous: { hard, preferences, sort, sortQuote },
    message: "Actually XL"
  }),
  config: { ...request.config, systemInstruction: instructions + conversationRules }
}
~~~

## 5. Search and respond

`respond()` calls `search()`. It compiles each clause into a test, skips out-of-stock SKUs and reads variant options or product attributes using the indexes. **Every hard condition must pass on the same SKU.**

| Example SKU | Color | Size | Price | Outcome |
|---|---|---|---:|---|
| A | Navy | L | ₹1,499 | Matches |
| B | Navy | L | ₹1,500 | Fails strict “under” |
| C | Navy | XL | ₹999 | Fails size |

Only A qualifies. The backend orders matches cheapest first and groups them into product cards. Soft preferences can influence ranking. If no exact match exists, the API returns `empty` and may show alternatives with the changed condition explained.

**Code path** — `src/catalog/index.ts` → `src/services/query.ts` → `src/providers/gemini.ts` → `src/services/response.ts` → `src/services/search.ts`
