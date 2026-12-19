# Help articles from question to cited answer

> “Is delivery free?”

A typical help request uses two Gemini calls. The first identifies the intent. The second selects evidence. Node.js verifies the evidence and returns the original policy text.

## 1. Prepare the articles once

At startup, `buildSections()` reads the Markdown articles in `data/help_centre/`. It accepts valid articles marked `current` and rejects conflicting current versions of the same ID. It splits each article by heading into two useful structures.

- `sections` is a Map for looking up the original text and citation metadata by key.
- `helpDocuments` is an array of keys, titles and text for retrieval.

## 2. Identify the intent

The browser posts the message to `/api/v1/query/search?view=products`. After input validation, `interpret()` sends Gemini the message, interpretation rules, catalog field and category hints, and a JSON schema. The help articles come later.

**Gemini SDK request** for a first turn with the default primary model. `instructions` combines the system prompt with field and category hints. `schema` comes from `z.toJSONSchema(interpretation.required())`.

~~~ts
const request = {
  model: "gemini-3.5-flash-lite",
  contents: "Is delivery free?",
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

Example first response, abbreviated

```json
{"intent":"help","hard":[],"preferences":[],"sort":"relevance"}
```

## 3. Retrieve candidate sections

The provider calls `retriever.retrieve(message)`. In automatic mode, the current collection fits within 12,000 serialized characters, so all sections go to the next call. Larger collections use keyword matching (BM25) and embedding similarity to shortlist up to six sections. If embeddings fail, keyword matching can still run.

## 4. Ask Gemini to select evidence

`select()` sends the original question and candidate sections as `{ message, sections }`, along with evidence-selection rules and the `supportSchema` JSON schema. Gemini must copy the question and select a section key and an exact quote.

**Second Gemini SDK request** with the same primary model. Only one retrieved section is shown. `selection` is the JSON Schema generated from `supportSchema`.

~~~ts
const evidenceRequest = {
  ...request,
  contents: JSON.stringify({
    message: "Is delivery free?",
    sections: [{
      key: "HC-001|When delivery is free",
      title: "Delivery charges",
      text: "Delivery is **free on orders of Rs 999 and above**. Below that, a flat Rs 59 applies and is shown at checkout before you pay."
    }]
  }),
  config: {
    ...request.config,
    systemInstruction: helpPrompt,
    responseJsonSchema: selection
  }
}
~~~

Example second response using the actual delivery article

```json
{
  "parts": [{
    "question": "Is delivery free?",
    "sources": [{
      "key": "HC-001|When delivery is free",
      "quote": "Delivery is **free on orders of Rs 999 and above**."
    }]
  }]
}
```

## 5. Verify and return the answer

The provider checks that the key was in the candidate list and attaches valid evidence as `support`. On the help branch, `search()` calls `answerHelp()`. It checks that the question parts reconstruct the full message, every part has a source and each quote occurs in the current section.

With valid evidence, the API returns `answered` with the full section and a citation to **HC-001, Delivery charges, version 2**. The shopper sees both the threshold and the fee below it.

> Delivery is **free on orders of Rs 999 and above**. Below that, a flat Rs 59 applies and is shown at checkout before you pay.

For “Where is my order?”, articles cannot establish personal order status. Gemini should return `{"parts":[]}`. The API returns `abstained` with a support link when available. A real quote can still be irrelevant, so quote verification alone cannot guarantee a correct answer.

**Code path** — `src/services/help.ts` → `src/services/query.ts` → `src/providers/gemini.ts` → `src/services/retrieval.ts` → `src/services/help.ts`
