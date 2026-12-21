/**
 * Step 04d: Emit TracerouteMonitor constructs for Catchpoint Traceroute tests.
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
import type { NormalizedExportFile, NormalizedTracerouteTest } from './shared/types.ts';

function freqToMinutes(seconds: number): number {
  return Math.max(1, Math.round(seconds / 60));
}

export function generateTracerouteMonitorCode(entity: NormalizedTracerouteTest): string {
  if (!entity.hostname) throw new Error(`Traceroute test ${entity.id} has no hostname`);
  const logicalId = uniqueLogicalId('traceroute', entity.name, entity.id);
  const { max, degraded } = deriveResponseTimes({});
  const privateLocationsLine =
    entity.privateLocations.length > 0 ? `\n  privateLocations: ${tsStringArray(entity.privateLocations)},` : '';
  const tags = ['source:catchpoint', 'catchpoint:traceroute', ...entity.tags];
  return `/**
 * Migrated from Catchpoint Traceroute test: ${entity.id}
 */
import {
  TracerouteMonitor,
  Frequency,
} from "checkly/constructs";

new TracerouteMonitor("${logicalId}", {
  name: "${escapeString(entity.name)}",
  tags: ${tsStringArray(tags)},
  request: {
    hostname: "${escapeString(entity.hostname)}",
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
  const tests = data.entities.filter((e): e is NormalizedTracerouteTest => e.type === 'traceroute');
  console.log('='.repeat(60));
  console.log('Checkly Traceroute Monitor Generator');
  console.log('='.repeat(60));
  console.log(`Traceroute tests: ${tests.length}`);
  if (tests.length === 0) return;
  for (const lt of ['public', 'private'] as const) {
    await mkdir(path.join(destRoot, '__checks__', 'traceroute', lt), { recursive: true });
  }
  const seen = new Set<string>();
  const counts = { public: 0, private: 0 };
  for (const entity of tests) {
    const lt: 'public' | 'private' = entity.privateLocations.length > 0 ? 'private' : 'public';
    let slug = sanitizeFilename(entity.name, entity.id);
    if (seen.has(slug)) slug = `${slug}-${entity.id.slice(-8)}`;
    seen.add(slug);
    await writeFile(
      path.join(destRoot, '__checks__', 'traceroute', lt, `${slug}.check.ts`),
      generateTracerouteMonitorCode(entity),
      'utf-8',
    );
    counts[lt]++;
  }
  console.log(`TracerouteMonitor: ${counts.public + counts.private} (public ${counts.public}, private ${counts.private})`);
}

const __filename = fileURLToPath(import.meta.url);
if (typeof process.argv[1] === 'string' && path.resolve(__filename) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error('Traceroute generator failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
