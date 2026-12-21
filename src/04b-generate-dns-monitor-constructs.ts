/**
 * Step 04b: Emit DnsMonitor constructs for Catchpoint DNS tests.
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
import type { NormalizedDnsTest, NormalizedExportFile } from './shared/types.ts';

const VALID_RECORDS = new Set(['A', 'AAAA', 'CNAME', 'MX', 'NS', 'PTR', 'SOA', 'SRV', 'TXT']);

function deriveRecordType(raw: string): string {
  const u = (raw ?? 'A').toUpperCase();
  if (VALID_RECORDS.has(u)) return u;
  console.warn(`  ! unknown DNS record type "${raw}", defaulting to A`);
  return 'A';
}

function freqToMinutes(seconds: number): number {
  return Math.max(1, Math.round(seconds / 60));
}

export function generateDnsMonitorCode(entity: NormalizedDnsTest): string {
  if (!entity.hostname) throw new Error(`DNS test ${entity.id} has no hostname`);
  const logicalId = uniqueLogicalId('dns', entity.name, entity.id);
  const recordType = deriveRecordType(entity.recordType);
  const { max, degraded } = deriveResponseTimes({});
  const privateLocationsLine =
    entity.privateLocations.length > 0 ? `\n  privateLocations: ${tsStringArray(entity.privateLocations)},` : '';
  const nameServerLine = entity.nameServer ? `\n    nameServer: "${escapeString(entity.nameServer)}",` : '';
  const assertions: string[] = [`      DnsAssertionBuilder.resolveTimeMs().lessThan(${max}),`];
  if (entity.expectedAnswer) {
    assertions.push(
      `      DnsAssertionBuilder.textAnswer().contains("${escapeString(entity.expectedAnswer)}"),`,
    );
  }

  const tags = [
    'source:catchpoint',
    'catchpoint:dns',
    ...entity.tags,
  ];

  return `/**
 * Migrated from Catchpoint DNS test: ${entity.id}
 */
import {
  DnsMonitor,
  DnsAssertionBuilder,
  Frequency,
} from "checkly/constructs";

new DnsMonitor("${logicalId}", {
  name: "${escapeString(entity.name)}",
  tags: ${tsStringArray(tags)},
  request: {
    hostname: "${escapeString(entity.hostname)}",
    recordType: "${recordType}",${nameServerLine}
    assertions: [
${assertions.join('\n')}
    ],
  },
  frequency: Frequency.${convertFrequency(freqToMinutes(entity.frequency))},
  locations: ["us-east-1"],${privateLocationsLine}
  degradedResponseTime: ${degraded},
  maxResponseTime: ${max},
  activated: ${entity.activated},
  muted: false,
});
`;
}

async function main(): Promise<void> {
  const destRoot = await getOutputRoot();
  const exportsDir = await getExportsDir();
  const inputFile = path.join(exportsDir, 'normalized-entities.json');
  if (!existsSync(inputFile)) {
    console.error(`Missing ${inputFile} — run "npm run convert:api" first.`);
    process.exit(1);
  }
  const data = JSON.parse(await readFile(inputFile, 'utf-8')) as NormalizedExportFile;
  const dnsTests = data.entities.filter((e): e is NormalizedDnsTest => e.type === 'dns');

  console.log('='.repeat(60));
  console.log('Checkly DNS Monitor Generator');
  console.log('='.repeat(60));
  console.log(`DNS tests: ${dnsTests.length}`);
  if (dnsTests.length === 0) return;

  for (const lt of ['public', 'private'] as const) {
    await mkdir(path.join(destRoot, '__checks__', 'dns', lt), { recursive: true });
  }

  const seen = new Set<string>();
  const counts = { public: 0, private: 0 };
  for (const entity of dnsTests) {
    const lt: 'public' | 'private' = entity.privateLocations.length > 0 ? 'private' : 'public';
    let slug = sanitizeFilename(entity.name, entity.id);
    if (seen.has(slug)) slug = `${slug}-${entity.id.slice(-8)}`;
    seen.add(slug);
    await writeFile(
      path.join(destRoot, '__checks__', 'dns', lt, `${slug}.check.ts`),
      generateDnsMonitorCode(entity),
      'utf-8',
    );
    counts[lt]++;
  }
  console.log(`DnsMonitor: ${counts.public + counts.private} (public ${counts.public}, private ${counts.private})`);
}

const __filename = fileURLToPath(import.meta.url);
if (typeof process.argv[1] === 'string' && path.resolve(__filename) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error('DNS generator failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
