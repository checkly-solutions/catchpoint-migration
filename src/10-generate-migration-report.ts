/**
 * Step 10 — write the migration report (markdown + JSON) and CSV mapping.
 */

import 'dotenv/config';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getExportsDir, getOutputRoot } from './shared/output-config.ts';
import { sanitizeFilename, uniqueLogicalId } from './shared/utils.ts';
import { shouldBeUrlMonitor } from './shared/http-routing.ts';
import type {
  NormalizedApiTest,
  NormalizedEntity,
  NormalizedExportFile,
  NormalizedWebTest,
} from './shared/types.ts';

type ChecklyTypeKey =
  | 'UrlMonitor'
  | 'ApiCheck'
  | 'DnsMonitor'
  | 'IcmpMonitor'
  | 'TracerouteMonitor'
  | 'SslMonitor'
  | 'BrowserCheck';

const TYPES: Array<{ key: ChecklyTypeKey; label: string; dir: string }> = [
  { key: 'UrlMonitor', label: 'URL Monitors', dir: 'url' },
  { key: 'ApiCheck', label: 'API Checks', dir: 'api' },
  { key: 'DnsMonitor', label: 'DNS Monitors', dir: 'dns' },
  { key: 'IcmpMonitor', label: 'ICMP (Ping) Monitors', dir: 'icmp' },
  { key: 'TracerouteMonitor', label: 'Traceroute Monitors', dir: 'traceroute' },
  { key: 'SslMonitor', label: 'SSL Monitors', dir: 'ssl' },
  { key: 'BrowserCheck', label: 'Browser Checks (Transaction + Mobile scaffolds)', dir: 'transaction' },
];

interface MappingRow {
  catchpoint_id: string;
  catchpoint_name: string;
  catchpoint_type: string;
  checkly_logical_id: string;
  checkly_uuid: string;
  checkly_check_type: string;
  checkly_locations: string;
  filename: string;
  status: 'migrated' | 'scaffold' | 'skipped';
  reason: string;
}

function md(text: string | undefined): string {
  return (text ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function csvEscape(value: string | undefined): string {
  if (value == null) return '';
  const s = String(value);
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function checklyTypeFor(entity: NormalizedEntity): ChecklyTypeKey {
  switch (entity.type) {
    case 'web':
      return shouldBeUrlMonitor(entity as NormalizedWebTest) ? 'UrlMonitor' : 'ApiCheck';
    case 'api':
      return 'ApiCheck';
    case 'dns':
      return 'DnsMonitor';
    case 'ping':
      return 'IcmpMonitor';
    case 'traceroute':
      return 'TracerouteMonitor';
    case 'ssl':
      return 'SslMonitor';
    case 'transaction':
    case 'mobile':
      return 'BrowserCheck';
  }
}

function dirFor(entity: NormalizedEntity, type: ChecklyTypeKey): string {
  if (entity.type === 'transaction') return 'transaction';
  if (entity.type === 'mobile') return 'mobile';
  return TYPES.find((t) => t.key === type)!.dir;
}

function ext(entity: NormalizedEntity): 'check.ts' | 'spec.ts' {
  return entity.type === 'transaction' || entity.type === 'mobile' ? 'spec.ts' : 'check.ts';
}

function buildMappingRow(entity: NormalizedEntity): MappingRow {
  const checklyType = checklyTypeFor(entity);
  const lt: 'public' | 'private' = entity.privateLocations.length > 0 ? 'private' : 'public';
  const slug = sanitizeFilename(entity.name, entity.id);
  const dir = dirFor(entity, checklyType);
  const isScaffold = entity.type === 'transaction' || entity.type === 'mobile';
  const prefix =
    checklyType === 'UrlMonitor'
      ? 'url'
      : checklyType === 'ApiCheck'
        ? 'api'
        : checklyType === 'BrowserCheck'
          ? entity.type === 'transaction'
            ? 'transaction'
            : 'mobile'
          : dir;
  return {
    catchpoint_id: entity.id,
    catchpoint_name: entity.name,
    catchpoint_type: entity.type,
    checkly_logical_id: uniqueLogicalId(prefix, entity.name, entity.id),
    checkly_uuid: 'FILL_AFTER_DEPLOY',
    checkly_check_type: checklyType,
    checkly_locations: (lt === 'private' ? entity.privateLocations : ['us-east-1']).join('|'),
    filename: `__checks__/${dir}/${lt}/${slug}.${ext(entity)}`,
    status: isScaffold ? 'scaffold' : 'migrated',
    reason: isScaffold
      ? `${entity.type === 'transaction' ? 'Transaction' : 'Mobile'} scaffold — review Playwright spec before activating.`
      : '',
  };
}

async function main(): Promise<void> {
  const outputRoot = await getOutputRoot();
  const exportsDir = await getExportsDir();
  const inPath = path.join(exportsDir, 'normalized-entities.json');
  if (!existsSync(inPath)) {
    console.error(`Missing ${inPath} — run "npm run convert:api" first.`);
    process.exit(1);
  }
  const data = JSON.parse(await readFile(inPath, 'utf-8')) as NormalizedExportFile;

  const byType: Record<ChecklyTypeKey, { public: number; private: number }> = {
    UrlMonitor: { public: 0, private: 0 },
    ApiCheck: { public: 0, private: 0 },
    DnsMonitor: { public: 0, private: 0 },
    IcmpMonitor: { public: 0, private: 0 },
    TracerouteMonitor: { public: 0, private: 0 },
    SslMonitor: { public: 0, private: 0 },
    BrowserCheck: { public: 0, private: 0 },
  };
  const rows = data.entities.map((e) => {
    const row = buildMappingRow(e);
    const lt: 'public' | 'private' = e.privateLocations.length > 0 ? 'private' : 'public';
    byType[row.checkly_check_type as ChecklyTypeKey][lt]++;
    return row;
  });
  for (const skip of data.skipped) {
    rows.push({
      catchpoint_id: String(skip.id),
      catchpoint_name: skip.name ?? '',
      catchpoint_type: skip.rawType ?? '',
      checkly_logical_id: '',
      checkly_uuid: '',
      checkly_check_type: 'Unsupported',
      checkly_locations: '',
      filename: '',
      status: 'skipped',
      reason: skip.reason,
    });
  }

  const header = [
    'catchpoint_id', 'catchpoint_name', 'catchpoint_type',
    'checkly_logical_id', 'checkly_uuid', 'checkly_check_type',
    'checkly_locations', 'filename', 'status', 'reason',
  ];
  const csv =
    [
      header.join(','),
      ...rows.map((r) => header.map((c) => csvEscape(r[c as keyof MappingRow] as string)).join(',')),
    ].join('\n') + '\n';
  await writeFile(path.join(outputRoot, 'migration-mapping.csv'), csv, 'utf-8');

  const lines: string[] = [];
  const p = (s = '') => lines.push(s);
  p('# Catchpoint → Checkly Migration Report');
  p('');
  p(`- **Generated:** ${new Date().toISOString()}`);
  p(`- **Account:** \`${path.basename(outputRoot)}\``);
  p(`- **Source:** Catchpoint REST API v2`);
  p('');
  p('## Totals');
  p('');
  p(`- Entities normalized: **${data.entities.length}**`);
  p(`- Entities skipped:    **${data.skipped.length}**`);
  p('');
  p('## What Migrated, By Checkly Type');
  p('');
  p('| Checkly type | Public | Private | Total | Output path |');
  p('|---|---:|---:|---:|---|');
  for (const t of TYPES) {
    const v = byType[t.key];
    const total = v.public + v.private;
    if (total === 0) continue;
    p(`| ${t.label} | ${v.public} | ${v.private} | ${total} | \`__checks__/${t.dir}/{public,private}/\` |`);
  }
  p('');
  if (data.skipped.length > 0) {
    p('## Not Migrated');
    p('');
    p('| Catchpoint ID | Name | Type | Reason |');
    p('|---|---|---|---|');
    for (const s of data.skipped) p(`| \`${s.id}\` | ${md(s.name)} | ${md(s.rawType)} | ${md(s.reason)} |`);
    p('');
  }
  const scaffolds = rows.filter((r) => r.status === 'scaffold');
  if (scaffolds.length > 0) {
    p('## Transaction + Mobile Scaffolds (Manual Review)');
    p('');
    p('Each scaffold BrowserCheck starts with `activated: false` and a `manual-review` tag. Review the spec file, tighten selectors or device emulation, then flip `activated: true`.');
    p('');
    p('| Catchpoint ID | Name | Type |');
    p('|---|---|---|');
    for (const s of scaffolds) p(`| \`${s.catchpoint_id}\` | ${md(s.catchpoint_name)} | ${md(s.catchpoint_type)} |`);
    p('');
  }
  p('## Next Steps');
  p('');
  p('1. Review `migration-mapping.csv` for the per-entity mapping.');
  p('2. Fill in any placeholder channels in `default_resources/alertChannels.ts`.');
  p('3. Walk the Transaction + Mobile scaffolds and activate them.');
  p('4. `cd checkly-migrated/<account>/ && npx checkly test` then `npx checkly deploy`.');

  await writeFile(path.join(outputRoot, 'migration-report.md'), lines.join('\n') + '\n', 'utf-8');
  await writeFile(
    path.join(outputRoot, 'migration-report.json'),
    JSON.stringify(
      { generatedAt: new Date().toISOString(), totals: { byType, skipped: data.skipped.length }, rows },
      null,
      2,
    ) + '\n',
    'utf-8',
  );

  console.log('='.repeat(60));
  console.log('Migration Report');
  console.log('='.repeat(60));
  console.log(`  migration-report.md    ${data.entities.length} migrated, ${data.skipped.length} skipped`);
  console.log(`  migration-report.json  full structured report`);
  console.log(`  migration-mapping.csv  ${rows.length} rows`);
}

// Avoid unused-import warnings while keeping the types available.
void (undefined as unknown as NormalizedApiTest);

const __filename = fileURLToPath(import.meta.url);
if (typeof process.argv[1] === 'string' && path.resolve(__filename) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error('Migration report failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
