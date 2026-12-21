/**
 * Step 01: Export every Catchpoint test, node, contact, and alert group
 * into JSON files under <output>/exports/.
 *
 * Writes:
 *   exports/catchpoint-export.json  (tests + nodes + node groups)
 *   exports/contacts.json
 *   exports/alert-groups.json
 *   exports/export-summary.json
 *
 * Reads credentials from .env (CATCHPOINT_CLIENT_ID, CATCHPOINT_CLIENT_SECRET,
 * CATCHPOINT_API_HOST).
 */

import 'dotenv/config';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CatchpointClient } from './shared/catchpoint-client.ts';
import { getExportsDir } from './shared/output-config.ts';
import { auditChecklyTypes, logAuditResult } from './shared/checkly-types-check.ts';
import type {
  CatchpointAlertGroup,
  CatchpointContact,
  CatchpointExportFile,
  CatchpointNode,
  CatchpointNodeGroup,
  CatchpointTest,
} from './shared/types.ts';

async function main(): Promise<void> {
  const clientId = process.env.CATCHPOINT_CLIENT_ID?.trim();
  const clientSecret = process.env.CATCHPOINT_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    console.error('Missing CATCHPOINT_CLIENT_ID or CATCHPOINT_CLIENT_SECRET. Copy .env.example to .env and fill in.');
    process.exit(1);
  }
  const apiHost = process.env.CATCHPOINT_API_HOST?.trim() || 'io.catchpoint.com';
  const client = new CatchpointClient({ clientId, clientSecret, apiHost });
  const exportsDir = await getExportsDir();

  console.log('='.repeat(60));
  console.log('Catchpoint Export');
  console.log('='.repeat(60));
  console.log(`Host:   https://${apiHost}/api/v2`);
  console.log(`Output: ${exportsDir}`);

  const audit = await auditChecklyTypes();
  logAuditResult(audit);

  async function safeList<T>(label: string, fn: () => Promise<T[]>): Promise<T[]> {
    console.log(`\nFetching ${label}...`);
    try {
      const data = await fn();
      console.log(`  wrote ${data.length} ${label}`);
      return data;
    } catch (err) {
      console.error(`  ${label} fetch failed: ${err instanceof Error ? err.message : err}`);
      return [];
    }
  }

  const tests = await safeList<CatchpointTest>('Tests', () => client.listTests());
  const nodes = await safeList<CatchpointNode>('Nodes', () => client.listNodes());
  const nodeGroups = await safeList<CatchpointNodeGroup>('Node Groups', () => client.listNodeGroups());
  const contacts = await safeList<CatchpointContact>('Contacts', () => client.listContacts());
  const alertGroups = await safeList<CatchpointAlertGroup>('Alert Groups', () => client.listAlertGroups());

  const exportFile: CatchpointExportFile = {
    exportedAt: new Date().toISOString(),
    apiHost,
    tests,
    nodes,
    nodeGroups,
    contacts,
    alertGroups,
  };

  await writeFile(
    path.join(exportsDir, 'catchpoint-export.json'),
    JSON.stringify(exportFile, null, 2) + '\n',
  );
  await writeFile(path.join(exportsDir, 'contacts.json'), JSON.stringify(contacts, null, 2) + '\n');
  await writeFile(path.join(exportsDir, 'alert-groups.json'), JSON.stringify(alertGroups, null, 2) + '\n');
  await writeFile(
    path.join(exportsDir, 'export-summary.json'),
    JSON.stringify(
      {
        exportedAt: exportFile.exportedAt,
        apiHost,
        counts: {
          tests: tests.length,
          nodes: nodes.length,
          nodeGroups: nodeGroups.length,
          contacts: contacts.length,
          alertGroups: alertGroups.length,
        },
      },
      null,
      2,
    ) + '\n',
  );

  console.log('\nExport complete.');
  console.log('Next: npm run convert:api');
}

const __filename = fileURLToPath(import.meta.url);
if (typeof process.argv[1] === 'string' && path.resolve(__filename) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error('Export failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
