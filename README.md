# Pocket Naturalist

A private, phone-first catalog of everything that lives in your home and yard.
Photograph an organism, tap a zone, and it is filed. Identification happens in
the app through OpenRouter, or later by any agent that can call an HTTP API.

One Cloudflare Worker serves everything:

| Part | What it does |
| --- | --- |
| Vue PWA (`src/app`) | Capture, catalog, zone and kingdom counts, yard map with pins, CSV export |
| Worker API (`src/worker`) | Stores originals in R2 (EXIF intact) and the catalog in D1 |
| Identification | OpenRouter vision model → strict JSON → GBIF canonical taxon |
| Agent API + MCP | Token-protected read and write-back for other agents |
| Cloudflare Access | Login in front of the whole app |
| Capacitor (`ios`, `android`) | Thin native shell around the deployed site |

## How a capture works

1. The phone uploads the original photo and a small preview. The Worker saves both and answers at once.
2. In the background the Worker sends the preview to OpenRouter. One photo can produce more than one entry (shared pots).
3. Each proposed name is matched to the GBIF backbone. `High` confidence entries with a GBIF match are confirmed. The others are marked for review.
4. With no OpenRouter key, the photo waits with status `pending` until an agent identifies it.

Captures made with no connection are kept on the phone and upload later.

## Run it locally

```sh
npm install
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev
npm test
```

Local development has no login. `.dev.vars` holds the local agent token (see `.dev.vars.example`).

## Deploy to your own account

This project uses the [`cf` CLI](https://developers.cloudflare.com/cf/), not Wrangler.

```sh
cf auth login
cf d1 create --name pocketnaturalist
cf r2 buckets create --name pocketnaturalist-media
```

1. Put the new D1 id and your Worker name in `cloudflare.config.ts` and in the `db:migrate:local` script.
2. Create two Cloudflare Access applications:
   - `<worker>.<subdomain>.workers.dev` with an **allow** policy for your email.
   - `<host>/api/agent/*` and `<host>/mcp` with a **bypass** policy. The Worker checks the token on these paths.
3. Put your Access team domain and the first application's audience tag in `cloudflare.config.ts`.
4. Create `.secrets.json` with `{ "AGENT_TOKEN": "<long random string>" }`.

```sh
cf d1 migrations apply <database-id>
cf deploy --secrets-file .secrets.json
```

Then open the app, go to **Setup**, and paste an OpenRouter API key.

## QA site

`npm run deploy:qa` publishes a second Worker, `pnat-qa`, from the same code. It shows the same screens on built-in sample data (`src/worker/qa.ts`).

- It has no login, no D1, no R2 and no OpenRouter calls, so agents can test the UI freely and at no cost.
- A capture is "identified" after 2.5 seconds with a sample species. The uploaded image is dropped.
- `POST /api/qa/reset` restores the sample data.
- The agent API and MCP are not part of it.

## Agent API

All calls need `Authorization: Bearer <AGENT_TOKEN>`. Add `X-Agent-Name: <name>` to label what the agent writes.

| Call | Purpose |
| --- | --- |
| `GET /api/agent/openapi.json` | OpenAPI 3.1 schema (no token). Import it as a ChatGPT Action or any tool definition. |
| `GET /api/agent/photos?status=pending` | Photos that still need identification, with image URLs |
| `POST /api/agent/photos/{id}/entries` | Write identifications for a photo |
| `GET /api/agent/entries?q=&kingdom=&review_status=` | Search the catalog |
| `PATCH /api/agent/entries/{id}` | Correct an entry or write `analysis` (Markdown) back |
| `GET /api/agent/summary`, `GET /api/agent/zones` | Counts by zone and kingdom, species list |

Image URLs in responses are signed and stop working after one hour, so an agent can open them without the token.

```sh
curl -H "Authorization: Bearer $AGENT_TOKEN" https://<host>/api/agent/photos?status=pending
```

### MCP

`POST /mcp` is a stateless Streamable HTTP MCP server with the same tools, plus `get_photo_image`, which returns the photo as image content.

```sh
claude mcp add --transport http naturalist https://<host>/mcp --header "Authorization: Bearer $AGENT_TOKEN"
```

## Native app

The native projects load the deployed site in a web view, so there is one codebase. Change the URL in `capacitor.config.ts`, then:

```sh
npx cap sync
npx cap open ios       # needs Xcode
npx cap open android   # needs Android Studio
```

Sign in works inside the web view with the Access one-time PIN. Google sign-in does not work in embedded web views.

## Data model

`areas → zones → photos → observations → taxa`. An observation is one catalog entry (`BIO-001`…). A taxon is one GBIF-matched species, so repeat sightings roll up. See `migrations/0001_init.sql`.
