/**
 * Step 04c: Emit IcmpMonitor constructs for Catchpoint Ping tests.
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
import type { NormalizedExportFile, NormalizedPingTest } from './shared/types.ts';

function freqToMinutes(seconds: number): number {
  return Math.max(1, Math.round(seconds / 60));
}

export function generateIcmpMonitorCode(entity: NormalizedPingTest): string {
  if (!entity.hostname) throw new Error(`Ping test ${entity.id} has no hostname`);
  const logicalId = uniqueLogicalId('icmp', entity.name, entity.id);
  const { max, degraded } = deriveResponseTimes({});
  const privateLocationsLine =
    entity.privateLocations.length > 0 ? `\n  privateLocations: ${tsStringArray(entity.privateLocations)},` : '';
  const ipFamilyLine = entity.ipFamily === 'IPv6' ? '\n    ipFamily: "IPv6",' : '';
  const tags = ['source:catchpoint', 'catchpoint:ping', ...entity.tags];
  return `/**
 * Migrated from Catchpoint Ping test: ${entity.id}
 */
import {
  IcmpMonitor,
  Frequency,
} from "checkly/constructs";

new IcmpMonitor("${logicalId}", {
  name: "${escapeString(entity.name)}",
  tags: ${tsStringArray(tags)},
  request: {
    hostname: "${escapeString(entity.hostname)}",${ipFamilyLine}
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
  const tests = data.entities.filter((e): e is NormalizedPingTest => e.type === 'ping');
  console.log('='.repeat(60));
  console.log('Checkly ICMP Monitor Generator');
  console.log('='.repeat(60));
  console.log(`Ping tests: ${tests.length}`);
  if (tests.length === 0) return;
  for (const lt of ['public', 'private'] as const) {
    await mkdir(path.join(destRoot, '__checks__', 'icmp', lt), { recursive: true });
  }
  const seen = new Set<string>();
  const counts = { public: 0, private: 0 };
  for (const entity of tests) {
    const lt: 'public' | 'private' = entity.privateLocations.length > 0 ? 'private' : 'public';
    let slug = sanitizeFilename(entity.name, entity.id);
    if (seen.has(slug)) slug = `${slug}-${entity.id.slice(-8)}`;
    seen.add(slug);
    await writeFile(
      path.join(destRoot, '__checks__', 'icmp', lt, `${slug}.check.ts`),
      generateIcmpMonitorCode(entity),
      'utf-8',
    );
    counts[lt]++;
  }
  console.log(`IcmpMonitor: ${counts.public + counts.private} (public ${counts.public}, private ${counts.private})`);
}

const __filename = fileURLToPath(import.meta.url);
if (typeof process.argv[1] === 'string' && path.resolve(__filename) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error('ICMP generator failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
