# How NuShop turns three shirts into a searchable catalog

**Start with a shopper's question.** “Show me navy cotton shirts in L under ₹1,500, cheapest first.” P1 explicitly lists those details. P3 hides them in its title. How does search find both?

## Input · Three products

This small example uses the three shirts from the recovery walkthrough. P2 has two variants so you can see how color can vary within a product.

```json
[
  {
    "product_id": "P1",
    "title": "Premium Cotton Shirt",
    "category_path": ["Men", "Clothing", "Shirts"],
    "attributes": { "material": "Cotton", "color": "Navy" },
    "option_types": [{ "name": "size" }],
    "variants": [
      { "sku": "SKU1", "options": { "size": "Large" }, "price": 1200, "stock": 5 },
      { "sku": "SKU2", "options": { "size": "XL" }, "price": 1400, "stock": 0 }
    ]
  },
  {
    "product_id": "P2",
    "title": "Classic Linen Shirt",
    "category_path": ["Women", "Clothing", "Shirts"],
    "attributes": { "material": "Linen" },
    "option_types": [{ "name": "size" }, { "name": "color" }],
    "variants": [
      { "sku": "SKU3", "options": { "size": "M", "color": "Black" }, "price": 1000, "stock": 10 },
      { "sku": "SKU4", "options": { "size": "L", "color": "White" }, "price": 1300, "stock": 3 }
    ]
  },
  {
    "product_id": "P3",
    "title": "Cotton Shirt - Navy - L",
    "category_path": ["Men", "Clothing", "Shirts"],
    "attributes": {},
    "option_types": [],
    "variants": [
      { "sku": "SKU5", "options": {}, "price": 900, "stock": 8 }
    ]
  }
]
```

## How to read the output

A **product** is a shirt design. A **SKU** identifies one particular version you can buy. For example, P2 is the Classic Linen Shirt, SKU3 is its black M version and SKU4 is its white L version. The walkthroughs below show expected behavior for the sample data, assuming the message is interpreted as described.

[loadCatalog()](./index.ts) reads JSON and passes the parsed array to `ingest(raw)`. For this example, pass the array above directly to `ingest`. The bundled catalog stays unchanged.

```ts
const index = ingest(raw);
const [P1, P2, P3] = index.products;
```

Below, `key → value` shows a Map entry. P1, P2 and P3 refer to the validated objects. Use `index.axes.get(P1)` with the object. Passing the string `"P1"` returns undefined.

**Pass 1** validates products, discovers fields and collects known values. **Pass 2** uses that vocabulary to recover missing details. P3 would still work if it appeared first in the file.

## Normalization · Why does “L” match “Large”?

[normalize.ts](./normalize.ts) creates consistent keys for comparisons. P1 keeps `"Large"` in its original variant options. Both the shopper’s `"L"` and the stored `"Large"` produce the same size key, `"l"`.

| Helper and example input | Output | What it does |
|---|---|---|
| `clean("  Navy   Blue ")` | `"navy blue"` | Applies Unicode NFC, trims, lowercases and collapses whitespace. |
| `fieldKey("Sleeve_Length")` | `"sleeve length"` | Treats underscores and hyphens as spaces in field names. Also maps `colour` to `color`. |
| `unitKey("Inches")` | `"in"` | Standardizes inch labels. The numeric measurement stays unchanged. |
| `key("size", "Large")` | `"l"` | Cleans values and applies aliases only for sizes. For example, `2XL` becomes `xxl`. |
| `observedKey("color", "navy-blue", new Set(["navy blue"]))` | `"navy blue"` | Prefers an exact key. Accepts a hyphen or space variation only when it identifies one known value. |
| `category("Shirt", index.leaves)` | `"shirts"` | Prefers an exact leaf, then tries simple singular and plural rules. Keeps the cleaned input if there is no unique match. |

The same file also defines `sparse(P3)`, which returns `true`, and `recover(P3, index.values, index.leaves)`, which returns the three facts shown in section 8.

## 1. products · What can the shopper buy?

> “Do you have the Classic Linen Shirt in black, size L?”

The shopper wants two things on the same shirt.

1. SKU3 has the right color (Black), but its size is M.
2. SKU4 has the right size (L), but its color is White.

**Result** — No exact match. Looking at P2 as a whole would be misleading because it offers both Black and L on different SKUs.

`Product[]` holds the validated input. The [schema](../schemas/catalog.ts) adds `description: ""` to all three examples. The array keeps the original variant options, prices and stock.

```js
index.products.map(p => p.product_id)  // ["P1", "P2", "P3"]
P1.variants[0]  // { sku: "SKU1", options: { size: "Large" }, price: 1200, stock: 5 }
P3.attributes   // {} even after recovery
```

[Search](../services/search.ts) checks each variant. P2 offers black in M and white in L. A request for black in L cannot combine those two SKUs.

## 2. titles · Does the message name a product exactly?

> “Premium Cotton Shirt”

The entire message is a product name.

1. Clean the message to `premium cotton shirt` and look it up in `titles`. The lookup returns [P1].
2. Open P1’s variants. SKU1 has 5 units left. SKU2 has 0.

**Result** — The exact title identifies P1 without a Gemini call. Only SKU1 is available to buy.

`Map<string, Product[]>` groups products by cleaned title. An array keeps every product when multiple sellers use the same title.

```text
"premium cotton shirt"    → [P1]
"classic linen shirt"     → [P2]
"cotton shirt - navy - l" → [P3]
```

[titleQuery()](../services/query.ts) can look up `index.titles.get(clean("PREMIUM Cotton Shirt"))` and find `[P1]`. An exact title can skip Gemini.

## 3. axes · Where should search look for color on this product?

> “Show me black shirts.”

The shopper cares about color. Where is that color stored?

1. For P1, `axes.get(P1).has("color")` is false. Read the shared color from the product. Both variants are Navy.
2. For P2, the same check is true. Read each variant’s color. SKU3 is Black and SKU4 is White. P3’s recovered color is Navy.

**Result** — Only SKU3 matches. Reading color from product attributes alone would miss it.

`Map<Product, Set<string>>` combines declared option names with keys actually seen in variant options. A Set removes duplicates and catches options a seller forgot to declare.

```text
P1 → Set { "size" }
P2 → Set { "size", "color" }
P3 → Set {}
```

```ts
const option = index.axes.get(p)?.has(field);
const source = option ? v.options : p.attributes;
```

| Product | Has color axis? | Where search looks | Result |
|---|---|---|---|
| P1 | No | Product attributes | Navy for both SKUs |
| P2 | Yes | Current variant options | Black for SKU3, White for SKU4 |
| P3 | No | Attributes, then inferred facts | Navy from the title |

If a field is a variant axis and a particular SKU lacks it, search treats it as missing. Falling back to a product-wide value could incorrectly qualify that SKU.

## 4. fields · How does the catalog represent each field?

> “Show me linen shirts.”

“Linen” is the requested value. The field to check is `material`.

1. Look up `fields.get("material")`. The catalog has a string attribute named `material`.
2. For P2, `axes` selects product attributes. Search uses the binding’s original name to read `P2.attributes.material`, which is "Linen".

**Result** — SKU3 and SKU4 both qualify because they share P2’s material. P1 and P3 are cotton.

`Map<string, Binding[]>` records the original property name, source, type and optional unit. Here every unit is undefined, so it is omitted for readability.

```text
"material" → [
  { name: "material", source: "attribute", type: "string" }
]
"color" → [
  { name: "color", source: "attribute", type: "string" },
  { name: "color", source: "option", type: "unknown" },
  { name: "color", source: "option", type: "string" }
]
"size" → [
  { name: "size", source: "option", type: "unknown" },
  { name: "size", source: "option", type: "string" }
]
```

`observe()` sees the declaration `{ name: "size" }` before seeing a value, so it records `unknown`. Seeing `"Large"` adds a string binding. Seeing `"XL"` reuses that binding.

**How fields and axes work together.** For P2, axes selects variant options. Search then checks the color bindings for a matching original property name in those options. This also supports a seller spelling the property `Color` when the normalized key is `color`.

## 5. values · Which values have we seen anywhere?

> “Show me navy shirts.”

Imagine Gemini extracts “shirts” and accidentally skips “navy”.

1. Compare the shopper’s words with the extracted filters. “Navy” is still unaccounted for.
2. Check `values.get("color").has("navy")`. It returns true, so verification can flag the missing color before search.

**Result** — If the filter is restored, SKU1 and SKU5 match. Without it, SKU3 and SKU4 could slip in even though they are black and white.

`Map<string, Set<string>>` stores distinct normalized values from attributes and variant options. The same `observe()` call skips blanks and nulls when building this vocabulary.

```text
"material" → Set { "cotton", "linen" }
"color"    → Set { "navy", "black", "white" }
"size"     → Set { "l", "xl", "m" }
```

`Large` and `L` both become `l`. XL is present even though SKU2 has zero stock. Vocabulary membership tells us a value exists somewhere. Search still checks availability per SKU.

[Evidence verification](../services/evidence.ts) can flag a known word such as “navy” if extraction skips it. Recovery also uses this vocabulary to interpret P3.

## 6. leaves · Which specific categories exist?

> “I need a shirt.”

The shopper says “shirt”, while every category path ends in “Shirts”.

1. Cleaning gives `shirt`. That exact key is absent from `leaves`.
2. The category helper tries the plural `shirts`. It finds exactly one matching category and uses that key.

**Result** — All three products pass the category check. The stock check then excludes SKU2, leaving four available variants.

`Map<string, string>` takes the last label from each category path. All three paths end in Shirts, so they share one entry.

```text
"shirts" → "Shirts"
```

The key supports consistent lookup. The value preserves the catalog label. During recovery, `category("Shirt", index.leaves)` resolves the singular word in P3's title to `"shirts"`.

## 7. parents · Which broader categories exist?

> “Show me women’s clothing.”

The shopper wants clothing from the women’s department.

1. Suppose the category filter is `Clothing` and the gender filter is `Women`. The parents Set tells search to look for Clothing before the final label in each path.
2. All three paths contain Clothing. In this example there is no gender attribute, so search checks the first path label. P1 and P3 start with Men. P2 starts with Women.

**Result** — Only P2 qualifies. The Clothing check alone would include all three products.

`Set<string>` collects normalized labels from `category_path.slice(0, -1)`.

```text
Set { "men", "clothing", "women" }
```

`index.parents.has("women")` tells search to check ancestor labels. Search then reads each product's path. Only P2 has Women as an ancestor. Clothing matches all three. The Set itself contains no product IDs.

## 8. inferred · What can we recover from P3's title?

> “Any navy cotton shirts in L under ₹1,000?”

The shopper needs navy, cotton and size L together, for less than ₹1,000.

1. P1 has the right combination in SKU1, but it costs ₹1,200. P2 is linen. That leaves P3, whose attributes and options are empty.
2. Search reads the facts recovered at startup from “Cotton Shirt - Navy - L”. It then checks SKU5’s actual price (₹900) and stock (8).

**Result** — Only SKU5 matches. The title supplies the missing description. The variant supplies price and availability.

`Map<Product, Map<string, Fact>>` keeps recovered facts separate from seller data. [sparse() and recover()](./normalize.ts) run after the first pass. Only P3 has exactly one variant, empty attributes, no declared options and empty variant options.

| Title fragment | Evidence used |
|---|---|
| Cotton Shirt | Shirts agrees with the declared leaf. Cotton is a known material. |
| Navy | P1 supplied this color. |
| L | The size vocabulary contains `l`. |

```text
P3 → Map {
  "color"    → { value: "Navy",   quote: "Navy" }
  "size"     → { value: "L",      quote: "L" }
  "material" → { value: "cotton", quote: "Cotton" }
}
```

```js
index.inferred.get(P3)?.get("color")?.value  // "Navy"
```

P3 already declares Shirts, so recovery skips storing category. The quote preserves the original spelling. If Navy were replaced with an unknown color such as Emerald, this example would yield no recovered facts because the required evidence is incomplete.

## 9. stats · Did ingestion work as expected?

> “Why can’t I find the Premium Cotton Shirt in XL?”

Treat this as a support investigation. How would you check whether the XL option was loaded?

1. Read the startup counts. Five variants loaded and one has zero stock. The counts do not identify which one.
2. Look up Premium Cotton Shirt in `titles`, then inspect P1’s variants. SKU2 exists, has size XL and has zero stock.

**Result** — XL was loaded successfully. Search excludes it because it is sold out. The counts helped investigate, while SKU2’s stock determined the outcome.

```js
{
  products: 3, variants: 5, uniqueSkus: 5, outOfStock: 1,
  unstructured: 1, recovered: 1, incomplete: 0
}
```

[Startup logging](../server.ts) exposes these counts. SKU2 accounts for the out-of-stock count. P3 accounts for both the sparse and recovered counts. Recovery measures completeness. A separate check is needed to establish accuracy.

## Walk someone through the result

**“Navy cotton shirts in L under ₹1,500, cheapest first.”** Once the query is interpreted, all requirements must hold for the same in-stock variant.

| SKU | Color / material / size | Price | Stock | Decision |
|---|---|---:|---:|---|
| SKU1 | Navy / Cotton / Large | ₹1,200 | 5 | Second. Large normalizes to L. |
| SKU2 | Navy / Cotton / XL | ₹1,400 | 0 | Exclude. Wrong size and unavailable. |
| SKU3 | Black / Linen / M | ₹1,000 | 10 | Exclude. Color, material and size differ. |
| SKU4 | White / Linen / L | ₹1,300 | 3 | Exclude. Color and material differ. |
| SKU5 | Navy / Cotton / L | ₹900 | 8 | First. All three facts came from the title. |

**Explain it in 20 seconds.** “We scan the catalog once to learn how products describe their variants and which values exist. Then we use that vocabulary to recover missing details from predictable titles. At search time we check one SKU at a time. That’s how we find the ₹900 shirt even though its attributes are empty, and avoid combining different variants into a product nobody can buy.”
