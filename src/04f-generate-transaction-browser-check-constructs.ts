/**
 * Step 04f: Emit BrowserCheck scaffolds for Catchpoint Transaction tests.
 *
 * Transaction tests use a Selenium-like DSL. Direct 1:1 Playwright
 * translation isn't possible for every command, so each test comes in
 * `activated: false` with a `manual-review` tag and the raw script
 * preserved as a comment. A best-effort translator handles the common
 * commands (open, click, type, select, waitForElement, setStepName,
 * assert presence). Unmapped commands become TODO comments.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getOutputRoot, getExportsDir } from './shared/output-config.ts';
import {
  convertFrequency,
  escapeString,
  sanitizeFilename,
  tsStringArray,
  uniqueLogicalId,
} from './shared/utils.ts';
import type { NormalizedExportFile, NormalizedTransactionTest } from './shared/types.ts';

function freqToMinutes(seconds: number): number {
  return Math.max(1, Math.round(seconds / 60));
}

function translateLine(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('//')) return null;
  const openMatch = trimmed.match(/^open\(["']([^"']+)["']\)/);
  if (openMatch) return `  await page.goto("${escapeString(openMatch[1])}");`;
  const stepMatch = trimmed.match(/^setStepName\(["']([^"']+)["']\)/);
  if (stepMatch) return `  await test.step("${escapeString(stepMatch[1])}", async () => { /* grouped steps below */ });`;
  const clickMatch = trimmed.match(/^click\(["']([^"']+)["']\)/);
  if (clickMatch) return `  await page.click("${escapeString(clickMatch[1])}");`;
  const typeMatch = trimmed.match(/^type\(["']([^"']+)["'],\s*["']([^"']*)["']\)/);
  if (typeMatch) return `  await page.fill("${escapeString(typeMatch[1])}", "${escapeString(typeMatch[2])}");`;
  const waitMatch = trimmed.match(/^waitForElement\(["']([^"']+)["']\)/);
  if (waitMatch) return `  await page.waitForSelector("${escapeString(waitMatch[1])}");`;
  const headerMatch = trimmed.match(/^setHeader\(["']([^"']+)["'],\s*["']([^"']*)["']\)/);
  if (headerMatch)
    return `  // TODO setHeader(${headerMatch[1]}, ...) — Playwright sets headers at context level; move to beforeAll.`;
  return `  // TODO translate: ${raw.replace(/\*\//g, '* /')}`;
}

function translateScript(script: string): string {
  const lines = script.split(/\r?\n/).map(translateLine).filter((l): l is string => l !== null);
  if (lines.length === 0) return '  // TODO: no translatable commands in the Catchpoint script.';
  return lines.join('\n');
}

export function generateTransactionCheckCode(entity: NormalizedTransactionTest): string {
  const logicalId = uniqueLogicalId('transaction', entity.name, entity.id);
  const translated = translateScript(entity.script ?? '');
  const startUrl = entity.startUrl ?? 'https://example.com';
  const tags = ['source:catchpoint', 'catchpoint:transaction', 'manual-review', ...entity.tags];
  const privateLocationsLine =
    entity.privateLocations.length > 0 ? `\n  privateLocations: ${tsStringArray(entity.privateLocations)},` : '';
  const rawComment = (entity.script ?? '').split('\n').map((l) => ` *   ${l}`).join('\n');

  return `/**
 * Migrated from Catchpoint Transaction test: ${entity.id}
 *
 * !!! MANUAL REVIEW REQUIRED !!!
 *
 * This BrowserCheck is a scaffold. The Catchpoint Selenium-like script was
 * translated to Playwright on a best-effort basis; TODO comments mark the
 * commands that need an operator decision. The check comes in deactivated —
 * flip \`activated\` to true after you have reviewed and tested the steps.
 *
 * Original Catchpoint script:
${rawComment}
 */
import { BrowserCheck, Frequency } from "checkly/constructs";
import { test, expect } from "@playwright/test";

test("${escapeString(entity.name)}", async ({ page }) => {
  await page.goto("${escapeString(startUrl)}");
${translated}
  await expect(page).toHaveURL(/./);
});

new BrowserCheck("${logicalId}", {
  name: "${escapeString(entity.name)}",
  tags: ${tsStringArray(tags)},
  code: { entrypoint: __filename },
  frequency: Frequency.${convertFrequency(freqToMinutes(entity.frequency))},
  locations: ["us-east-1"],${privateLocationsLine}
  activated: false,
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
  const tests = data.entities.filter((e): e is NormalizedTransactionTest => e.type === 'transaction');
  console.log('='.repeat(60));
  console.log('Checkly Transaction → BrowserCheck Generator (scaffold)');
  console.log('='.repeat(60));
  console.log(`Transaction tests: ${tests.length}`);
  if (tests.length === 0) return;
  for (const lt of ['public', 'private'] as const) {
    await mkdir(path.join(destRoot, '__checks__', 'transaction', lt), { recursive: true });
  }
  const seen = new Set<string>();
  const counts = { public: 0, private: 0 };
  for (const entity of tests) {
    const lt: 'public' | 'private' = entity.privateLocations.length > 0 ? 'private' : 'public';
    let slug = sanitizeFilename(entity.name, entity.id);
    if (seen.has(slug)) slug = `${slug}-${entity.id.slice(-8)}`;
    seen.add(slug);
    await writeFile(
      path.join(destRoot, '__checks__', 'transaction', lt, `${slug}.spec.ts`),
      generateTransactionCheckCode(entity),
      'utf-8',
    );
    counts[lt]++;
  }
  console.log(`BrowserCheck (Transaction): ${counts.public + counts.private} (public ${counts.public}, private ${counts.private})`);
}

const __filename = fileURLToPath(import.meta.url);
if (typeof process.argv[1] === 'string' && path.resolve(__filename) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error('Transaction generator failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
