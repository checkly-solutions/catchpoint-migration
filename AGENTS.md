# AGENTS.md

Operating manual for AI coding assistants working in this repo. Read this first, then defer to `README.md` for depth.

## What this is

A one-way ETL pipeline that converts Catchpoint synthetic tests (Web, API, DNS, Ping, Traceroute, SSL, Transaction, Mobile) into Checkly CLI TypeScript constructs. Modeled on the [SolarWinds Observability migrator](https://github.com/checkly-solutions/solarwinds-migration) — when extending a step, read the corresponding step there first.

## What this is NOT

- NOT the SolarWinds Pingdom (legacy Pingdom) migrator. Pingdom is a SolarWinds brand but sits on a different API; use `checkly-solutions/pingdom-migration` for those accounts.
- NOT the SolarWinds Observability migrator (`solarwinds-migration`).
- NOT a general-purpose Catchpoint API client. Only the endpoints required to export tests + nodes + contacts + alert groups are wired up.

## Running scripts

TypeScript runs directly via `jiti` — there is no build step.

```bash
npm install
cp .env.example .env
npm run migrate:all
```

Individual stages (see `package.json`):

```bash
npm run export              # 01   REST API → exports/*.json
npm run convert:api         # 02   normalize tests
npm run filter              # 03   partition by type
npm run generate:web        # 04   Web + API tests → UrlMonitor / ApiCheck
npm run generate:dns        # 04b  DNS tests → DnsMonitor
npm run generate:ping       # 04c  Ping tests → IcmpMonitor
npm run generate:traceroute # 04d  Traceroute → TracerouteMonitor
npm run generate:ssl        # 04e  SSL tests → SslMonitor
npm run generate:transaction # 04f Transactions → BrowserCheck scaffold
npm run generate:mobile     # 04g  Mobile emulation → BrowserCheck scaffold
npm run generate:alerts     # 09   Alert Groups → default_resources/alertChannels.ts
npm run generate:report     # 10   migration-report.md + .json + migration-mapping.csv
```

## Conventions that bite if missed

- **ESM + `.ts` import specifiers.** `package.json` has `"type": "module"` and `tsconfig` uses `NodeNext`. Relative imports must include the `.ts` extension.
- **Public/private split is structural.** A test whose `privateLocations` array is non-empty is routed to `private/` folders; everything else goes to `public/`.
- **Shared helpers only.** Frequency conversion, logical-id derivation, filename sanitization, response-time derivation, and string escaping all live in `src/shared/utils.ts`. Don't reimplement them in a numbered step.
- **Keep the raw test around.** Every `NormalizedEntity` carries its raw Catchpoint test payload in `raw`. Generators read it when they need a field the normalizer hasn't surfaced yet.
- **The routing predicate is one file.** `src/shared/http-routing.ts shouldBeUrlMonitor` decides UrlMonitor vs ApiCheck for Web tests. The migration report (step 10) calls the same predicate so the CSV mapping and the generated code never drift.
- **Transaction + Mobile tests are scaffolds.** They come in `activated: false` with a `manual-review` tag. Don't flip them to true in the generator — that's an operator step after the spec is reviewed.
- **Alert channels use native Checkly constructs.** PagerDuty, Opsgenie, MS Teams, and Incident.io webhooks route to their respective native constructs, not to `WebhookAlertChannel`. Only truly unrecognized webhook types fall through to `WebhookAlertChannel`.

## Checkly capability claims — verify, don't guess

Verify against live Checkly docs (checklyhq.com) rather than this repo's comments. The Checkly CLI version in use is pinned in `package.json` (`^8.15.0`).

## Catchpoint API notes

- Base URL: `https://io.catchpoint.com/api/v2` (override with `CATCHPOINT_API_HOST`).
- Auth: OAuth2 client credentials. The client exchanges `CATCHPOINT_CLIENT_ID` + `CATCHPOINT_CLIENT_SECRET` at `/ui/api/token` for a bearer token. Tokens cached in-process until a minute before expiry.
- Test-type IDs vary by product; see https://docs.catchpoint.com/docs/rest-api-enumeration. `src/02-convert-catchpoint-api-to-json.ts TEST_TYPE_BY_ID` maps numeric IDs to our discriminators. Unknown types fall back to the typeName string hint; truly unknown tests land in `skipped-entities.json`.
- The `/v2/nodes`, `/v2/contacts`, and `/v2/alert-groups` endpoints may not be available on every tier; the client swallows 403/404 for those so the pipeline keeps going.
- Rate limits: the client enforces a 200ms gap between requests by default; tune with `CatchpointClientOptions.throttleMs` if an account allows more.
