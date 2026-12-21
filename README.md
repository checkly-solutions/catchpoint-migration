# Catchpoint → Checkly Migration

Automated migration of Catchpoint synthetic tests, nodes, contacts, and alert groups into deployment-ready Checkly CLI TypeScript constructs.

> **Status:** `0.1` scaffold. Every supported Catchpoint test type has a generator. Transaction + Mobile tests emit `BrowserCheck` scaffolds with `activated: false` and a `manual-review` tag. Alert channels come over as native Checkly constructs (Email, SMS, Slack, PagerDuty, Opsgenie, MS Teams, Incident.io, Webhook).

## What Catchpoint test types are covered?

| Catchpoint test type | Checkly target |
|---|---|
| Web (bare GET, no headers, no body, no auth, no content assertion) | `UrlMonitor` |
| Web (everything else) | `ApiCheck` |
| API | `ApiCheck` (bearer token promoted to `Authorization` header) |
| DNS | `DnsMonitor` |
| Ping | `IcmpMonitor` |
| Traceroute | `TracerouteMonitor` |
| SSL | `SslMonitor` |
| Transaction (Selenium-like DSL) | `BrowserCheck` scaffold (best-effort Playwright translation, manual review) |
| Mobile emulation (iPhone / Pixel / Galaxy) | `BrowserCheck` scaffold with Playwright device descriptor |
| Streaming / Playback | skipped, flagged in the report |

## Pipeline

| Step | Script | Writes |
|---|---|---|
| 01 | `npm run export` | `exports/catchpoint-export.json`, `exports/contacts.json`, `exports/alert-groups.json`, `exports/export-summary.json` |
| 02 | `npm run convert:api` | `exports/normalized-entities.json`, `exports/skipped-entities.json` |
| 03 | `npm run filter` | one JSON file per test type under `exports/` |
| 04 | `npm run generate:web` | `__checks__/url/{public,private}/` + `__checks__/api/{public,private}/` |
| 04b | `npm run generate:dns` | `__checks__/dns/{public,private}/` |
| 04c | `npm run generate:ping` | `__checks__/icmp/{public,private}/` |
| 04d | `npm run generate:traceroute` | `__checks__/traceroute/{public,private}/` |
| 04e | `npm run generate:ssl` | `__checks__/ssl/{public,private}/` |
| 04f | `npm run generate:transaction` | `__checks__/transaction/{public,private}/` scaffolds |
| 04g | `npm run generate:mobile` | `__checks__/mobile/{public,private}/` scaffolds |
| 09 | `npm run generate:alerts` | `default_resources/alertChannels.ts`, `exports/alert-plan.json`, `exports/alert-channel-mapping.json` |
| 10 | `npm run generate:report` | `migration-report.md`, `migration-report.json`, `migration-mapping.csv` |

Run the whole thing with `npm run migrate:all`.

## Getting started

```bash
npm install
cp .env.example .env
# Fill in CATCHPOINT_CLIENT_ID + CATCHPOINT_CLIENT_SECRET + CHECKLY_ACCOUNT_NAME
npm run migrate:all
```

Output lands in `checkly-migrated/<account>/`.

## Catchpoint credentials

Generate client credentials in the Catchpoint portal under API → Client Credentials. The migrator exchanges them for a short-lived bearer token at `POST https://io.catchpoint.com/ui/api/token` and sends the token on every request. Tokens are cached in-process until a minute before expiry.

## Alerting

The migrator emits native Checkly constructs rather than raw webhooks:

| Catchpoint webhook integration type | Checkly channel |
|---|---|
| Slack | `SlackAlertChannel` |
| PagerDuty | `PagerdutyAlertChannel` (`serviceKey` pulled from Catchpoint config) |
| Opsgenie | `OpsgenieAlertChannel` (`apiKey` + region; priority defaults to `P3`) |
| MS Teams | `MSTeamsAlertChannel` |
| Incident.io | `IncidentioAlertChannel` |
| Generic webhook | `WebhookAlertChannel` |

Contacts are deduped by email (case-insensitive) and by phone number. Services missing a required field in Catchpoint (service key for PagerDuty, API key for Opsgenie / Incident.io, webhook URL for Slack / MS Teams / generic webhook) are emitted with a `TODO_*` placeholder value and an inline comment so the generated project typechecks on first run. Every placeholder is flagged in the migration report.

## Runtime audit against Checkly's live construct list

Step 01 hits `/docs/llms.txt` on startup and warns if Checkly ships a construct this migrator doesn't know about. Non-fatal; update `src/shared/checkly-types-check.ts` when a new construct appears.

## Modeled on the other migrators

- [uptrends-migration](https://github.com/checkly-solutions/uptrends-migration)
- [solarwinds-migration](https://github.com/checkly-solutions/solarwinds-migration)
- [pingdom-migration](https://github.com/checkly-solutions/pingdom-migration)
