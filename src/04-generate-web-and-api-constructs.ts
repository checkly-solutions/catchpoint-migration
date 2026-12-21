/**
 * Step 04: Emit Checkly constructs for Catchpoint Web and API tests.
 *
 * Reads:
 *   exports/normalized-entities.json  (filters type === 'web' or 'api')
 *
 * Writes:
 *   __checks__/url/{public,private}/<slug>.check.ts  bare-GET web tests
 *   __checks__/api/{public,private}/<slug>.check.ts  everything else
 *
 * Routing: shared/http-routing.ts shouldBeUrlMonitor.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getOutputRoot, getExportsDir } from './shared/output-config.ts';
import {
  convertFrequency,
  deriveResponseTimes,
  escapeString,
  sanitizeFilename,
  tsStringArray,
  uniqueLogicalId,
} from './shared/utils.ts';
import { shouldBeUrlMonitor } from './shared/http-routing.ts';
import type {
  NormalizedApiTest,
  NormalizedExportFile,
  NormalizedWebTest,
} from './shared/types.ts';

interface GenerateOptions {
  withAlertChannels?: boolean;
}

function commonTags(entity: NormalizedWebTest | NormalizedApiTest): string[] {
  return [
    'source:catchpoint',
    `catchpoint:${entity.type}`,
    ...(entity.tags ?? []),
  ];
}

function privateLocationsLine(entity: NormalizedWebTest | NormalizedApiTest): string {
  if (entity.privateLocations.length === 0) return '';
  return `\n  privateLocations: ${tsStringArray(entity.privateLocations)},`;
}

function freqToMinutes(seconds: number): number {
  return Math.max(1, Math.round(seconds / 60));
}

export function generateUrlMonitorCode(
  entity: NormalizedWebTest,
  opts: GenerateOptions = {},
): string {
  if (!entity.url) throw new Error(`Web test ${entity.id} has no url`);
  const logicalId = uniqueLogicalId('url', entity.name, entity.id);
  const status = entity.expectedStatusCode ?? 200;
  const { max, degraded } = deriveResponseTimes({});
  const alertChannelsImport = opts.withAlertChannels
    ? '\nimport { alertChannels } from "../../../default_resources/alertChannels";\n'
    : '';
  const alertChannelsProp = opts.withAlertChannels ? '  alertChannels,\n' : '';

  return `/**
 * Migrated from Catchpoint Web test: ${entity.id}
 */
import {
  UrlMonitor,
  UrlAssertionBuilder,
  Frequency,
} from "checkly/constructs";${alertChannelsImport}

new UrlMonitor("${logicalId}", {
  name: "${escapeString(entity.name)}",
  tags: ${tsStringArray(commonTags(entity))},
  request: {
    url: "${escapeString(entity.url)}",
    followRedirects: true,
    assertions: [
      UrlAssertionBuilder.statusCode().equals(${status}),
    ],
  },
  frequency: Frequency.${convertFrequency(freqToMinutes(entity.frequency))},
  locations: ["us-east-1"],${privateLocationsLine(entity)}
  degradedResponseTime: ${degraded},
  maxResponseTime: ${max},
  activated: ${entity.activated},
  muted: false,
${alertChannelsProp}});
`;
}

function detectBodyType(headers: Array<{ name: string; value: string }>): string {
  const ct = headers.find((h) => h.name.toLowerCase() === 'content-type');
  if (!ct) return 'RAW';
  const v = ct.value.toLowerCase();
  if (v.includes('application/json')) return 'JSON';
  if (v.includes('application/x-www-form-urlencoded')) return 'FORM';
  return 'RAW';
}

export function generateApiCheckCode(
  entity: NormalizedWebTest | NormalizedApiTest,
  opts: GenerateOptions = {},
): string {
  if (!entity.url) throw new Error(`${entity.type} test ${entity.id} has no url`);
  const logicalId = uniqueLogicalId('api', entity.name, entity.id);
  const status = entity.expectedStatusCode ?? 200;
  const { max, degraded } = deriveResponseTimes({});
  const headers = entity.headers;
  const bodyType = detectBodyType(headers);

  const assertions: string[] = [`      AssertionBuilder.statusCode().equals(${status}),`];
  for (const contentNeedle of entity.contentAssertions) {
    assertions.push(
      `      AssertionBuilder.textBody().contains("${escapeString(contentNeedle)}"),`,
    );
  }

  const requestExtras: string[] = [];

  // Checkly ApiCheck headers use { key, value } shape; Catchpoint's model uses { name, value }.
  const headersForChecklyRaw = headers.map((h) => ({ key: h.name, value: h.value }));

  // For API tests, promote bearer token to an Authorization header (Checkly ApiCheck has no bearer field).
  if (entity.type === 'api' && entity.bearerToken) {
    const already = headersForChecklyRaw.find((h) => h.key.toLowerCase() === 'authorization');
    if (!already) {
      headersForChecklyRaw.unshift({ key: 'Authorization', value: `Bearer ${entity.bearerToken}` });
    }
  }

  if (headersForChecklyRaw.length > 0) {
    const headerLines = headersForChecklyRaw
      .map((h) => `      { key: "${escapeString(h.key)}", value: "${escapeString(h.value)}" }`)
      .join(',\n');
    requestExtras.push(`    headers: [\n${headerLines}\n    ],`);
  }
  if (entity.basicAuth) {
    requestExtras.push(
      `    basicAuth: { username: "${escapeString(entity.basicAuth.username)}", password: "${escapeString(entity.basicAuth.password)}" },`,
    );
  }
  if (entity.body && entity.body.length > 0) {
    const body = entity.body.replace(/`/g, '\\`').replace(/\$/g, '\\$');
    requestExtras.push(`    body: \`${body}\`,`);
    requestExtras.push(`    bodyType: "${bodyType}",`);
  }

  const alertChannelsImport = opts.withAlertChannels
    ? '\nimport { alertChannels } from "../../../default_resources/alertChannels";\n'
    : '';
  const alertChannelsProp = opts.withAlertChannels ? '  alertChannels,\n' : '';

  return `/**
 * Migrated from Catchpoint ${entity.type === 'api' ? 'API' : 'Web'} test: ${entity.id}
 */
import {
  ApiCheck,
  AssertionBuilder,
  Frequency,
} from "checkly/constructs";${alertChannelsImport}

new ApiCheck("${logicalId}", {
  name: "${escapeString(entity.name)}",
  tags: ${tsStringArray(commonTags(entity))},
  request: {
    url: "${escapeString(entity.url)}",
    method: "${entity.method}",
    assertions: [
${assertions.join('\n')}
    ],
${requestExtras.join('\n')}${requestExtras.length > 0 ? '\n' : ''}  },
  frequency: Frequency.${convertFrequency(freqToMinutes(entity.frequency))},
  locations: ["us-east-1"],${privateLocationsLine(entity)}
  degradedResponseTime: ${degraded},
  maxResponseTime: ${max},
  activated: ${entity.activated},
  muted: false,
${alertChannelsProp}});
`;
}

async function main(): Promise<void> {
  const sourceRoot = await getOutputRoot();
  const exportsDir = await getExportsDir();
  const inputFile = path.join(exportsDir, 'normalized-entities.json');
  if (!existsSync(inputFile)) {
    console.error(`Missing ${inputFile} — run "npm run convert:api" first.`);
    process.exit(1);
  }

  const standaloneApi = (process.env.CHECKLY_API_PROJECT_NAME ?? '').trim();
  const standaloneUrl = (process.env.CHECKLY_URL_PROJECT_NAME ?? '').trim();
  const standalone = Boolean(standaloneApi || standaloneUrl);
  const destRoot = standalone
    ? path.join('./checkly-migrated', standaloneApi || standaloneUrl)
    : sourceRoot;

  const data = JSON.parse(await readFile(inputFile, 'utf-8')) as NormalizedExportFile;
  const web = data.entities.filter((e): e is NormalizedWebTest => e.type === 'web');
  const api = data.entities.filter((e): e is NormalizedApiTest => e.type === 'api');

  console.log('='.repeat(60));
  console.log('Checkly Web + API Generator');
  console.log('='.repeat(60));
  console.log(`Web: ${web.length}, API: ${api.length}`);
  if (web.length + api.length === 0) return;

  for (const target of ['url', 'api'] as const) {
    for (const lt of ['public', 'private'] as const) {
      await mkdir(path.join(destRoot, '__checks__', target, lt), { recursive: true });
    }
  }

  const counts: Record<'url' | 'api', Record<'public' | 'private', number>> = {
    url: { public: 0, private: 0 },
    api: { public: 0, private: 0 },
  };
  const seen = new Set<string>();

  for (const entity of web) {
    const target: 'url' | 'api' = shouldBeUrlMonitor(entity) ? 'url' : 'api';
    const lt: 'public' | 'private' = entity.privateLocations.length > 0 ? 'private' : 'public';
    let slug = sanitizeFilename(entity.name, entity.id);
    if (seen.has(`${target}/${slug}`)) slug = `${slug}-${entity.id.slice(-8)}`;
    seen.add(`${target}/${slug}`);
    const code =
      target === 'url'
        ? generateUrlMonitorCode(entity, { withAlertChannels: standalone })
        : generateApiCheckCode(entity, { withAlertChannels: standalone });
    await writeFile(path.join(destRoot, '__checks__', target, lt, `${slug}.check.ts`), code, 'utf-8');
    counts[target][lt]++;
  }

  for (const entity of api) {
    const lt: 'public' | 'private' = entity.privateLocations.length > 0 ? 'private' : 'public';
    let slug = sanitizeFilename(entity.name, entity.id);
    if (seen.has(`api/${slug}`)) slug = `${slug}-${entity.id.slice(-8)}`;
    seen.add(`api/${slug}`);
    const code = generateApiCheckCode(entity, { withAlertChannels: standalone });
    await writeFile(path.join(destRoot, '__checks__', 'api', lt, `${slug}.check.ts`), code, 'utf-8');
    counts.api[lt]++;
  }

  console.log(`UrlMonitor: ${counts.url.public + counts.url.private} (public ${counts.url.public}, private ${counts.url.private})`);
  console.log(`ApiCheck:   ${counts.api.public + counts.api.private} (public ${counts.api.public}, private ${counts.api.private})`);
}

const __filename = fileURLToPath(import.meta.url);
if (typeof process.argv[1] === 'string' && path.resolve(__filename) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error('Web/API generator failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
