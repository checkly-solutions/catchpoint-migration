/**
 * Step 02: Normalize the raw Catchpoint payload into the shape downstream
 * generators consume.
 *
 * Writes:
 *   exports/normalized-entities.json  every supported test normalized
 *   exports/skipped-entities.json     tests with no Checkly mapping
 *
 * Catchpoint test-type enumeration reference:
 *   https://docs.catchpoint.com/docs/rest-api-enumeration
 */

import 'dotenv/config';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getExportsDir } from './shared/output-config.ts';
import type {
  CatchpointAlertGroup,
  CatchpointExportFile,
  CatchpointNode,
  CatchpointNodeGroup,
  CatchpointTest,
  CatchpointTestType,
  NormalizedApiTest,
  NormalizedDnsTest,
  NormalizedEntity,
  NormalizedExportFile,
  NormalizedMobileTest,
  NormalizedPingTest,
  NormalizedSslTest,
  NormalizedTracerouteTest,
  NormalizedTransactionTest,
  NormalizedWebTest,
} from './shared/types.ts';

/**
 * Catchpoint numeric typeId → our discriminator. Reference:
 * https://docs.catchpoint.com/docs/rest-api-enumeration
 */
const TEST_TYPE_BY_ID: Record<number, CatchpointTestType> = {
  0: 'web',
  1: 'web',
  2: 'transaction',
  3: 'api',
  5: 'ping',
  6: 'dns',
  8: 'traceroute',
  9: 'ssl',
  11: 'playback',
  18: 'api',
  19: 'api',
  23: 'mobile',  // iPhone
  24: 'mobile',  // Google Pixel
  25: 'mobile',  // Galaxy S
};

const TEST_TYPE_BY_NAME_HINT: Array<{ needle: string; type: CatchpointTestType }> = [
  { needle: 'transaction', type: 'transaction' },
  { needle: 'webpage', type: 'web' },
  { needle: 'web page', type: 'web' },
  { needle: 'object', type: 'web' },
  { needle: 'api', type: 'api' },
  { needle: 'dns', type: 'dns' },
  { needle: 'ping', type: 'ping' },
  { needle: 'traceroute', type: 'traceroute' },
  { needle: 'ssl', type: 'ssl' },
  { needle: 'certificate', type: 'ssl' },
  { needle: 'streaming', type: 'playback' },
  { needle: 'playback', type: 'playback' },
  { needle: 'iphone', type: 'mobile' },
  { needle: 'pixel', type: 'mobile' },
  { needle: 'galaxy', type: 'mobile' },
];

function classify(raw: CatchpointTest): CatchpointTestType {
  const id = raw.type?.id;
  if (typeof id === 'number' && TEST_TYPE_BY_ID[id]) return TEST_TYPE_BY_ID[id];
  const name = (raw.type?.name ?? '').toLowerCase();
  for (const { needle, type } of TEST_TYPE_BY_NAME_HINT) {
    if (name.includes(needle)) return type;
  }
  return 'unknown';
}

function tagsOf(raw: CatchpointTest): string[] {
  const out: string[] = [];
  if (Array.isArray(raw.labels)) {
    for (const l of raw.labels) {
      if (!l?.name) continue;
      out.push(l.value ? `${l.name}:${l.value}` : l.name);
    }
  }
  if (raw.productId !== undefined) out.push(`catchpoint:product:${raw.productId}`);
  if (raw.folderId !== undefined) out.push(`catchpoint:folder:${raw.folderId}`);
  out.push(`migration_check_id:${raw.id}`);
  return out;
}

function frequencySeconds(raw: CatchpointTest): number {
  const unit = (raw.schedule?.frequency?.unit ?? 'minute').toLowerCase();
  const value = raw.schedule?.frequency?.value ?? 5;
  if (unit.startsWith('second')) return value;
  if (unit.startsWith('hour')) return value * 3600;
  return value * 60;
}

function headersOf(raw: CatchpointTest): Array<{ name: string; value: string }> {
  return (raw.request?.headers ?? [])
    .filter((h): h is { name: string; value?: string } => !!h?.name)
    .map((h) => ({ name: h.name, value: h.value ?? '' }));
}

function contentAssertionsOf(raw: CatchpointTest): string[] {
  return (raw.validations ?? [])
    .filter((v) => (v.type ?? '').toLowerCase().includes('content') && v.value)
    .map((v) => String(v.value));
}

function expectedStatusCodeOf(raw: CatchpointTest): number | undefined {
  const statusVal = raw.validations?.find((v) =>
    (v.type ?? '').toLowerCase().includes('status'),
  )?.value;
  if (!statusVal) return undefined;
  const n = Number(statusVal);
  return Number.isInteger(n) && n >= 100 && n < 600 ? n : undefined;
}

function privateLocationsOf(
  raw: CatchpointTest,
  nodeIndex: Map<number, CatchpointNode>,
  nodeGroupIndex: Map<number, CatchpointNodeGroup>,
): string[] {
  const names = new Set<string>();
  for (const nodeId of raw.nodes?.nodeIds ?? []) {
    const n = nodeIndex.get(nodeId);
    if (n?.isPrivate && n.name) names.add(slugify(n.name));
  }
  for (const groupId of raw.nodes?.nodeGroupIds ?? []) {
    const g = nodeGroupIndex.get(groupId);
    if (!g) continue;
    for (const nodeId of g.nodeIds ?? []) {
      const n = nodeIndex.get(nodeId);
      if (n?.isPrivate && n.name) names.add(slugify(n.name));
    }
  }
  return Array.from(names);
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'private-node';
}

function normalizeMethod(raw: string | undefined): string {
  const m = (raw ?? 'GET').toUpperCase();
  if (['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(m)) return m;
  return 'GET';
}

/* ---------- per-type normalizers ---------- */

function normalizeWeb(raw: CatchpointTest, pl: string[]): NormalizedWebTest {
  const auth = raw.request?.authentication;
  const basicAuth =
    auth && (auth.type ?? '').toLowerCase() === 'basic' && auth.username
      ? { username: auth.username, password: auth.password ?? '' }
      : undefined;
  return {
    id: String(raw.id),
    name: raw.name ?? `web-${raw.id}`,
    type: 'web',
    activated: (raw.status?.name ?? '').toLowerCase() !== 'inactive',
    frequency: frequencySeconds(raw),
    tags: tagsOf(raw),
    privateLocations: pl,
    alertGroupIds: raw.alertGroupIds ?? [],
    raw,
    url: (raw.request?.url ?? raw.subject ?? '').trim(),
    method: normalizeMethod(raw.request?.method),
    headers: headersOf(raw),
    body: raw.request?.body ?? undefined,
    basicAuth,
    contentAssertions: contentAssertionsOf(raw),
    expectedStatusCode: expectedStatusCodeOf(raw),
  };
}

function normalizeApi(raw: CatchpointTest, pl: string[]): NormalizedApiTest {
  const auth = raw.request?.authentication;
  const kind = (auth?.type ?? '').toLowerCase();
  const basicAuth =
    kind === 'basic' && auth?.username
      ? { username: auth.username, password: auth.password ?? '' }
      : undefined;
  const bearerToken = kind === 'bearer' ? auth?.password : undefined;
  return {
    id: String(raw.id),
    name: raw.name ?? `api-${raw.id}`,
    type: 'api',
    activated: (raw.status?.name ?? '').toLowerCase() !== 'inactive',
    frequency: frequencySeconds(raw),
    tags: tagsOf(raw),
    privateLocations: pl,
    alertGroupIds: raw.alertGroupIds ?? [],
    raw,
    url: (raw.request?.url ?? raw.subject ?? '').trim(),
    method: normalizeMethod(raw.request?.method),
    headers: headersOf(raw),
    body: raw.request?.body ?? undefined,
    basicAuth,
    bearerToken,
    contentAssertions: contentAssertionsOf(raw),
    expectedStatusCode: expectedStatusCodeOf(raw),
  };
}

function normalizeDns(raw: CatchpointTest, pl: string[]): NormalizedDnsTest {
  return {
    id: String(raw.id),
    name: raw.name ?? `dns-${raw.id}`,
    type: 'dns',
    activated: (raw.status?.name ?? '').toLowerCase() !== 'inactive',
    frequency: frequencySeconds(raw),
    tags: tagsOf(raw),
    privateLocations: pl,
    alertGroupIds: raw.alertGroupIds ?? [],
    raw,
    hostname: (raw.subject ?? '').trim(),
    recordType: (raw.dns?.recordType ?? 'A').toUpperCase(),
    nameServer: raw.dns?.server ?? undefined,
    expectedAnswer: raw.dns?.expectedAnswer ?? undefined,
  };
}

function normalizePing(raw: CatchpointTest, pl: string[]): NormalizedPingTest {
  const subject = (raw.subject ?? '').trim();
  const ipFamily = subject.includes(':') ? 'IPv6' : 'IPv4';
  return {
    id: String(raw.id),
    name: raw.name ?? `ping-${raw.id}`,
    type: 'ping',
    activated: (raw.status?.name ?? '').toLowerCase() !== 'inactive',
    frequency: frequencySeconds(raw),
    tags: tagsOf(raw),
    privateLocations: pl,
    alertGroupIds: raw.alertGroupIds ?? [],
    raw,
    hostname: subject,
    ipFamily,
  };
}

function normalizeTraceroute(raw: CatchpointTest, pl: string[]): NormalizedTracerouteTest {
  return {
    id: String(raw.id),
    name: raw.name ?? `traceroute-${raw.id}`,
    type: 'traceroute',
    activated: (raw.status?.name ?? '').toLowerCase() !== 'inactive',
    frequency: frequencySeconds(raw),
    tags: tagsOf(raw),
    privateLocations: pl,
    alertGroupIds: raw.alertGroupIds ?? [],
    raw,
    hostname: (raw.subject ?? '').trim(),
  };
}

function normalizeSsl(raw: CatchpointTest, pl: string[]): NormalizedSslTest {
  const subject = (raw.subject ?? '').trim();
  const [host, portStr] = subject.split(':');
  const port = portStr ? Number(portStr) : undefined;
  return {
    id: String(raw.id),
    name: raw.name ?? `ssl-${raw.id}`,
    type: 'ssl',
    activated: (raw.status?.name ?? '').toLowerCase() !== 'inactive',
    frequency: frequencySeconds(raw),
    tags: tagsOf(raw),
    privateLocations: pl,
    alertGroupIds: raw.alertGroupIds ?? [],
    raw,
    hostname: host,
    port: port && Number.isInteger(port) ? port : undefined,
    warningDays: raw.ssl?.warningThreshold ?? undefined,
  };
}

function normalizeTransaction(raw: CatchpointTest, pl: string[]): NormalizedTransactionTest {
  const script = raw.script ?? '';
  const match = script.match(/open\(["']([^"']+)["']\)/);
  const startUrl = match ? match[1] : raw.subject ?? undefined;
  return {
    id: String(raw.id),
    name: raw.name ?? `transaction-${raw.id}`,
    type: 'transaction',
    activated: false,  // scaffolds come in off; operator flips after review
    frequency: frequencySeconds(raw),
    tags: [...tagsOf(raw), 'manual-review'],
    privateLocations: pl,
    alertGroupIds: raw.alertGroupIds ?? [],
    raw,
    startUrl,
    script,
  };
}

function normalizeMobile(raw: CatchpointTest, pl: string[]): NormalizedMobileTest {
  return {
    id: String(raw.id),
    name: raw.name ?? `mobile-${raw.id}`,
    type: 'mobile',
    activated: false,  // scaffolds; operator picks the device descriptor
    frequency: frequencySeconds(raw),
    tags: [...tagsOf(raw), 'manual-review'],
    privateLocations: pl,
    alertGroupIds: raw.alertGroupIds ?? [],
    raw,
    url: (raw.request?.url ?? raw.subject ?? '').trim(),
    deviceName: raw.mobile?.deviceName ?? raw.type?.name,
  };
}

async function main(): Promise<void> {
  const exportsDir = await getExportsDir();
  const inputPath = path.join(exportsDir, 'catchpoint-export.json');
  const data: CatchpointExportFile = JSON.parse(await readFile(inputPath, 'utf-8'));

  const nodeIndex = new Map(data.nodes.map((n) => [n.id, n] as const));
  const nodeGroupIndex = new Map(data.nodeGroups.map((g) => [g.id, g] as const));

  const normalized: NormalizedEntity[] = [];
  const skipped: NormalizedExportFile['skipped'] = [];

  for (const raw of data.tests) {
    const kind = classify(raw);
    const pl = privateLocationsOf(raw, nodeIndex, nodeGroupIndex);
    switch (kind) {
      case 'web':
        normalized.push(normalizeWeb(raw, pl));
        break;
      case 'api':
        normalized.push(normalizeApi(raw, pl));
        break;
      case 'dns':
        normalized.push(normalizeDns(raw, pl));
        break;
      case 'ping':
        normalized.push(normalizePing(raw, pl));
        break;
      case 'traceroute':
        normalized.push(normalizeTraceroute(raw, pl));
        break;
      case 'ssl':
        normalized.push(normalizeSsl(raw, pl));
        break;
      case 'transaction':
        normalized.push(normalizeTransaction(raw, pl));
        break;
      case 'mobile':
        normalized.push(normalizeMobile(raw, pl));
        break;
      case 'playback':
        skipped.push({
          id: raw.id,
          name: raw.name,
          reason: 'Catchpoint streaming / playback tests have no Checkly equivalent.',
          rawType: raw.type?.name,
        });
        break;
      default:
        skipped.push({
          id: raw.id,
          name: raw.name,
          reason: `Unrecognized Catchpoint test type (id=${raw.type?.id}, name=${raw.type?.name}).`,
          rawType: raw.type?.name,
        });
    }
  }

  const out: NormalizedExportFile = {
    convertedAt: new Date().toISOString(),
    count: normalized.length,
    entities: normalized,
    skipped,
  };

  await writeFile(path.join(exportsDir, 'normalized-entities.json'), JSON.stringify(out, null, 2) + '\n');
  await writeFile(path.join(exportsDir, 'skipped-entities.json'), JSON.stringify(skipped, null, 2) + '\n');

  console.log('='.repeat(60));
  console.log('Catchpoint → Checkly Normalization');
  console.log('='.repeat(60));
  const byType: Record<string, number> = {};
  for (const n of normalized) byType[n.type] = (byType[n.type] ?? 0) + 1;
  console.log(`  normalized: ${normalized.length}`);
  for (const [type, count] of Object.entries(byType)) console.log(`    ${type}: ${count}`);
  console.log(`  skipped:    ${skipped.length}`);
}

// Avoid unused-import warnings while keeping these types available for jsdoc.
void (undefined as unknown as CatchpointAlertGroup);

const __filename = fileURLToPath(import.meta.url);
if (typeof process.argv[1] === 'string' && path.resolve(__filename) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error('Normalization failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
