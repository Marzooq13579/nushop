# NuShop

A clothing search and help assistant built with Node.js 24, TypeScript, Express 5, React and Gemini. Ask for a product, refine the filters, or ask about a store policy. Every exact offer must satisfy all mandatory filters on **one in-stock variant**. Help answers quote current articles and link to their sources.

[Setup](#start-here) · [Assignment coverage](#assignment-coverage) · [Architecture](#architecture) · [Evaluation](#how-to-read-the-results) · [Screenshots](#screenshots)

## Start here

After accepting the GitHub invitation, clone the private repository with your GitHub account. Run all commands from the repository root beside `package.json`. The catalog and help files ship with the project. No database is required.

### Prerequisites on a fresh machine

- **Docker installed and running** for the Docker setup. Use Docker Desktop with Linux containers or Docker Engine with Compose v2 supporting `up --wait`. The image includes Node.js 24 and npm.
- **A Gemini API key or Google Cloud Application Default Credentials (ADC)** for natural-language searches and help answers. See [Gemini access](#gemini-access) for setup. Without credentials, the launchers start a local demo with exact-title search.

Prefer to run without Docker? See [Quick review with Node.js 24](#quick-review-with-nodejs-24).

## Assignment coverage

All six phases are implemented. [Skip to Docker setup](#docker-launchers) or [run the offline evaluation](#quick-review-with-nodejs-24).

| Phase | What NuShop does | How to verify |
|---|---|---|
| 0 · Inspect the data | Profiles 155 products and 537 variants, including 53 products with sparse metadata. | `npm run catalog` |
| 1 · Understand a message | Extracts intent, mandatory filters, preferences, exclusions and sorting. | `npm run parse -- "cheapest formal trousers in 32"` |
| 2 · Find matching products | Checks every requirement against the same in-stock variant. If nothing qualifies, close matches identify the relaxed constraint. | [Search examples](#screenshots) |
| 3 · Answer help questions | Cites the current article, section and URL or acknowledges missing evidence and links to support. | Compare “How long do I have to return something?” with “Do you ship to Nepal?” |
| 4 · Evaluate accuracy | Checks results against an independent catalog calculation and tests scripted conversations. | `npm run eval` · [Results](#how-to-read-the-results) |
| 5 · Explain decisions | Documents assumptions, alternatives, trade-offs, failure modes, priorities and AI tool use. | [DECISIONS.md](DECISIONS.md) |

### Bonus features

| Feature | Implementation |
|---|---|
| **Multi-turn conversations** | In the same chat, try “White shirts, nothing expensive” then “Is this available in XL?” The assistant keeps the colour, category and price preference and adds size XL. Clear or refresh resets the context. |
| Configurable replies | [assistant_config.yaml](assistant_config.yaml) controls persona, language and verbosity independently of product matching. |
| Docker and React UI | The [launchers](#docker-launchers) build and serve the chat UI with paginated results, variant details and clickable citations. |
| Seller instructions and unrelated requests | Seller descriptions stay out of the extraction prompt. Unrelated requests receive an out-of-scope reply. |
| Deeper evaluation | `npm test` runs regression checks. The [model comparison](benchmarks/README.md) reports failures, measured latency and **estimated** token costs. |

## Installation

### Docker launchers

Run the start command for your platform. When finished, run the corresponding stop command from the same directory.

| Platform | Start | Stop |
|---|---|---|
| Windows (PowerShell 5.1+) | `./start.ps1` | `./start.ps1 -Stop` |
| macOS / Linux (Bash and curl) | `bash start.sh` | `bash start.sh --stop` |

On any platform, you can also stop and remove the application containers with the following command. It preserves your `.env` file, credentials and Docker image.

```sh
docker compose down
```

Both launchers create a missing `.env` from the example, preserve existing settings, build the image, wait for health, check the React assets and open the URL when a desktop is available. The default is http://127.0.0.1:3000. Auto mode prefers a configured Gemini key, then a Google Cloud project with ADC. With neither configured it starts a **local demo**. Try the exact title `Loom & Co Sequin Maxi Dress`. Natural-language interpretation and help require [Gemini access](#gemini-access).

| Task | macOS / Linux | Windows PowerShell |
|---|---|---|
| Use existing Google ADC | `bash start.sh --auth adc --project YOUR_PROJECT_ID` | `./start.ps1 -Auth ADC -Project YOUR_PROJECT_ID` |
| Use API key in `.env` | `bash start.sh --auth key` | `./start.ps1 -Auth Key` |
| Local demo on another port | `bash start.sh --auth local --port 3100` | `./start.ps1 -Auth Local -Port 3100` |
| Validate settings without starting | `bash start.sh --check` | `./start.ps1 -Check` |
| Skip browser launch | `bash start.sh --no-open` | `./start.ps1 -NoOpen` |

For a nonstandard ADC path add `--adc-file "/path/to/application_default_credentials.json"` or `-AdcFile` in PowerShell. The credential file is mounted read-only. On native Linux run the script as your ordinary Docker-enabled user so the container can read your private ADC file. Use `docker compose logs nushop` for diagnostics. The launch check verifies the server and UI assets. Test a live shopper message separately to confirm model access.

### Quick review with Node.js 24

Install dependencies, run one shopper message and evaluate the bundled data. These commands work without credentials.

```sh
npm ci
npm run ask -- "Loom & Co Sequin Maxi Dress"
npm run eval
```

The exact title returns ten in-stock variants across three products. To test natural language, follow [Gemini access](#gemini-access) and run `npm run ask -- "navy shirt in L under 1500"`. For the browser UI, run `npm start` or use the Docker launchers above.

See [engineering decisions](DECISIONS.md), [evaluation results](#how-to-read-the-results) and [screenshots](#screenshots).

### Native install and evaluation

After the quick review, run `npm test` and `npm run lint:check` for regression tests, formatting and type checks. With Gemini configured, try the parser, help desk and web app.

```sh
npm run parse -- "cheapest formal trousers in 32"
npm run ask -- "is delivery free and can I exchange sizes?"
npm start
```

`npm start` builds React and starts Express on loopback. Keep the terminal open. If port 3000 is busy, use the URL printed by the server. Stop with Ctrl+C. Use `npm run catalog` for ingestion statistics and `npm run lint` to format and type-check.

### Gemini access

Gemini is the only external AI service used at runtime. Once installed, NuShop can run offline evaluations and exact-title lookups without credentials. Natural-language searches and help questions require **one** of the following setups. Use your own credentials. Live calls consume quota and may incur charges.

| Choose | What you need | Project ID in NuShop |
|---|---|---|
| Gemini Developer API | A Gemini API key from Google AI Studio | No. The key is already associated with a project. |
| Google Cloud with Application Default Credentials (ADC) | Google Cloud CLI, access to a Cloud project and permission to invoke its models | Yes. Set `GOOGLE_CLOUD_PROJECT` or pass the project to the Docker launcher. |

**Create the local settings file once.** Run one of these in the directory containing `package.json`. The Docker launcher also creates it on first startup.

```powershell
# Windows PowerShell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
```

```bash
# macOS / Linux
[ -f .env ] || cp .env.example .env
```

Edit the existing lines in `.env`. Keep the other defaults. Replace the placeholders below. Never commit or share `.env`, API keys or ADC files. Restart the app after changes.

#### Option A — Gemini Developer API key

1. Open [Google AI Studio API keys](https://aistudio.google.com/apikey). Sign in and create a key for a project you can use. See [Google's key setup guide](https://ai.google.dev/gemini-api/docs/api-key).
2. Set these two lines in `.env`. No local Google Cloud CLI login is needed.

```dotenv
GEMINI_API_KEY=REPLACE_WITH_YOUR_GEMINI_API_KEY
GOOGLE_CLOUD_PROJECT=
```

3. Start with `npm start` for native Node, `./start.ps1 -Auth Key` for Windows Docker or `bash start.sh --auth key` for macOS/Linux Docker.

A nonblank `GEMINI_API_KEY` selects the Developer API. Confirm that your key has access to the configured models. If your organization disallows API keys, use Option B.

#### Option B — Google Cloud ADC (used in live testing)

1. In the [Cloud Console](https://console.cloud.google.com/), select a project. Copy the **project ID**, not its display name or numeric project number. Confirm billing, quota and access to the [Vertex AI API](https://console.cloud.google.com/apis/library/aiplatform.googleapis.com) and the required models. Ask your project administrator if you lack permission to enable the API or invoke models.
2. Install the [Google Cloud CLI](https://cloud.google.com/sdk/docs/install) on the host. Run the following even when using Docker. Replace `example-shop-123456` with your project ID. The first command creates local application credentials through a browser sign-in. Signing in to the CLI alone does not complete this step.

```sh
gcloud auth application-default login
gcloud auth application-default set-quota-project example-shop-123456
```

The second command selects the ADC quota project and requires permission to use services on that project. If your organization provides a separate quota project, use its ID for that command. See [local ADC setup](https://cloud.google.com/docs/authentication/set-up-adc-local-dev-environment) and [quota project permissions](https://docs.cloud.google.com/sdk/gcloud/reference/auth/application-default/set-quota-project).

3. Set these lines in `.env`. Leave the key empty and make sure neither `GEMINI_API_KEY` nor `GOOGLE_API_KEY` is exported in the terminal. The example uses the same project for model requests and quota.

```dotenv
GEMINI_API_KEY=
GOOGLE_CLOUD_PROJECT=example-shop-123456
GOOGLE_CLOUD_LOCATION=global
```

4. Run `npm start`, `./start.ps1 -Auth ADC` or `bash start.sh --auth adc`. Docker mounts the host ADC file read-only. Do not copy the credential JSON into the project. For Docker only, you can supply the project directly with `-Project example-shop-123456` or `--project example-shop-123456`.

#### Verify a live request

In the browser, type **cheapest formal trousers in 32**. With a native installation you can also run the following from the project directory.

```sh
npm run ask -- "cheapest formal trousers in 32"
```

Look for `status: matched` in View JSON or the CLI output, with waist 32 and ascending price order. Try **How long do I have to return something?** to check help selection and citations. The bundled policy is HC-014. A healthy server or an exact product title alone does not verify Gemini access.

| Symptom | What to check |
|---|---|
| Wrong authentication method | Shell variables can override `.env`. Clear stale keys in the current terminal and restart. In PowerShell use `Remove-Item Env:GEMINI_API_KEY,Env:GOOGLE_API_KEY -ErrorAction SilentlyContinue`. In Bash use `unset GEMINI_API_KEY GOOGLE_API_KEY`. |
| ADC file missing or expired | Run `gcloud auth application-default login` on the host again, then restart the launcher. |
| Provider unavailable / HTTP 503 | Check the project ID, enabled API, model permissions, billing, quota and connectivity. A provider quota error can surface as 503 from NuShop. |
| Model unavailable | Check `GEMINI_MODEL=gemini-3.5-flash-lite` and `GEMINI_FALLBACK_MODEL=gemini-3.8-flash` against your account and region. The fallback handles validation repairs. It does not retry authentication or quota failures. |

Default help retrieval uses full text for the bundled articles. Larger collections in auto mode or explicit hybrid mode also use `gemini-embedding-001` with the same credentials. No separate embedding key is required. Live evaluation used Cloud ADC. The API-key path was tested with a stub.

## Architecture

```mermaid
flowchart TD
    UI["React"] --> API["Express controller"]
    API --> Q["Validate input and check title"]
    CLI["Node CLI"] --> Q
    Q -->|Exact title| S["Filter and rank variants"]
    Q -->|Natural language| G["Gemini 3.5 Flash-Lite"]
    G --> V{"Validate extracted plan"}
    V -->|Invalid or incomplete| F["Gemini 3.8 Flash"]
    F -->|Corrected plan| V
    V -->|Search| M["Resolve category and merge edits"]
    M --> S
    C[("In-memory catalog")] --> S
    V -->|Help| H["Retrieve current sections"]
    D[("Help articles")] --> H
    H --> E["Flash-Lite selects evidence"]
    E --> A{"Verify keys and quotes"}
    A -->|Repairable error| F
    F -->|Corrected evidence| A
    A -->|Cite or abstain| R["Format response"]
    V -->|Clarify or decline| R
    S --> R
    Y["assistant_config.yaml"] --> R
    R --> O["JSON to CLI or browser"]
```

1. **Startup** validates the catalog with Zod, discovers fields and units, indexes titles and recovers limited facts from unambiguous single-variant titles. Product descriptions stay local. To test another catalog, set `CATALOG_PATH` for Node or replace the mounted `data/catalog.json` and restart.
2. **Interpretation** sends the message, bounded field and category hints and optional prior filters. The default primary uses Minimal thinking. A single shared correction budget allows one Low-thinking Flash call for malformed output, missed terms or invalid evidence. Explicit uncertainty and service outages do not trigger that repair.
3. **Search** combines mandatory clauses with AND. Alternatives within a clause use OR. Preferences affect ranking. Only an empty exact set can produce separately labelled one-filter alternatives. React keeps the previous query in memory, groups results supplied by the API and pages locally. Refresh or Clear resets the conversation.
4. **Help** sends all current sections for the small bundled corpus. Above 12,000 serialized characters, auto mode combines BM25 and cached document embeddings, using lexical retrieval during warmup or outages. Only verified sections can be cited. A valid quotation can still miss the question.

## Code map

| Path | Responsibility |
|---|---|
| `src/server.ts`, `app.ts`, `cli.ts` | Start HTTP, serve React, expose product details and run single or piped CLI requests. |
| `src/routes/` and `src/controllers/` | Connect Express endpoints to the shared query and response services. |
| `src/catalog/` and `src/schemas/` | Validate data and requests, normalize values, build in-memory indexes and report coverage. |
| `src/prompts/` and `src/providers/` | Define extraction instructions, authenticate, call Gemini and enforce the correction budget. |
| `src/services/` | Verify evidence, resolve categories, merge follow-ups, search, retrieve policies and format replies. |
| `client/` | React conversation, product cards, details, citations, styling and pagination. |
| `data/` | Original catalog, development messages and help centre Markdown. Keep private. |
| `eval/` and `test/` | Independent catalog checks, scripted and live evaluations, regression and integration tests. |
| `benchmarks/` | Model comparisons, timing, cost estimates and known misses. |
| `vendor/` | Small compatibility adapter for Node's native DOMException. |
| `start.sh`, `start.ps1`, `Dockerfile`, `compose*.yaml` | Bootstrap, build the non-root runtime and mount data, settings and optional ADC. |

## API and settings

Send JSON such as `{"message":"cotton shirts"}`. To refine, send the last usable `query` object as `previous` alongside the new message.

| Endpoint | Result |
|---|---|
| `GET /health` | Process readiness. Does not test Gemini credentials. |
| `POST /api/v1/query/parse` | Verified interpretation only. |
| `POST /api/v1/query/search` | Status, query, total, variant offers or cited help. |
| `POST /api/v1/query/search?view=products` | All matching product cards and matching SKUs. Total counts variants. |
| `GET /api/v1/product?id=…&sku=…` | All variants of the identified product, including sold-out options. |

Edit [assistant_config.yaml](assistant_config.yaml) and restart. Set `persona` to `warm_helpful` or `brisk_minimal`, `language` to `en`, `hi` or `hinglish` and `verbosity` to `terse`, `normal` or `detailed`. `max_results` sets the regular offer limit and UI page size (1–100, default 3). Exact-title lookups retain all offers. Currency is INR. `show_reasoning: false` hides parsed filters and the JSON inspector while retaining API context. Policy quotes and catalog values keep their source wording. UI controls remain English.

## How to read the results

On the supplied catalog, all 306 colour, size and strict price combinations agreed with an independent calculation from the raw data. Of these, 155 correctly returned no exact match (`empty`). The remaining searches produced 445 matches counting repeats across budgets (`occurrences`), covering 260 unique offers (`distinct`). With the default three-offer limit, 321 offers appear across the first pages (`visible`). These counts measure coverage. Live language accuracy is evaluated separately.

The most concerning failure was an unsupported payment answer. A quote can appear in a current article without answering the shopper’s specific question. I would prioritize this over improving recall on vague searches.

- `npm run eval` checks 306 catalog combinations against an independent oracle, 53 sparse records, 25 scripted messages, six follow-up turns and 20 extras. Scripted plans isolate backend behavior from Gemini. Run on the original data.
- `npm test` runs 80 automated tests. `npm run eval:live` sends 31 supplied messages through Express and Gemini. A prior run passed 31/31. A subsequent run passed 28/31 on the first run. All three provider errors passed on a separate sequential retry with both chains replayed. These examples informed prompt development.
- The separate shopper benchmark passed 98/101 scored model cases. A Hinglish exclusion, a human-support request and an unsupported payment question failed. Results can vary. See [model measurements](benchmarks/README.md) and [engineering decisions](DECISIONS.md).
- `node eval/retrieval.ts` checks lexical candidates. Add `--hybrid` after the script name and load credentials with `node --env-file-if-exists=.env eval/retrieval.ts --hybrid` for the optional live embedding check. Retrieval coverage measures evidence availability, not answer accuracy.

For HTTP 503, check credentials, model access and quota. HTTP 502 indicates malformed model output. If Docker cannot connect, start the Linux engine and verify `docker info`. Native installation runs independently of Docker.

## Screenshots

| Search and price sorting | Variant prices and stock |
|---|---|
| ![Cheapest formal trousers in waist 32](nushop_screenshots/nushop_demo_1.png) | ![Expanded trousers with individual prices and stock counts](nushop_screenshots/nushop_demo_2.png) |
| **No exact match and labelled alternatives** | **Out-of-scope request and return to shopping** |
| ![Navy shirt request with the relaxed filter shown per alternative](nushop_screenshots/nushop_demo_3.png) | ![The assistant declines a milk request and handles a dress search](nushop_screenshots/nushop_demo_4.png) |
| **Policy answer with a source** | **Unverified policy and support link** |
| ![Return window with article, section and version](nushop_screenshots/nushop_demo_5.png) | ![The assistant cannot confirm shipping to Nepal and offers support](nushop_screenshots/nushop_demo_6.png) |
