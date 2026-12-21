/**
 * Step 04g: Emit BrowserCheck scaffolds for Catchpoint mobile emulation tests.
 *
 * Catchpoint's mobile tests use fixed device profiles (iPhone 7, Google Pixel,
 * Galaxy S8). Checkly's BrowserCheck runs under Playwright, which ships a
 * named device descriptors table; we pick the closest match and emit a
 * BrowserCheck scaffold with that device preset. Comes in deactivated.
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
import type { NormalizedExportFile, NormalizedMobileTest } from './shared/types.ts';

function freqToMinutes(seconds: number): number {
  return Math.max(1, Math.round(seconds / 60));
}

function playwrightDeviceFor(deviceName: string | undefined): string {
  const s = (deviceName ?? '').toLowerCase();
  if (s.includes('iphone')) return 'iPhone 14';
  if (s.includes('pixel')) return 'Pixel 7';
  if (s.includes('galaxy')) return 'Galaxy S9+';
  if (s.includes('ipad')) return 'iPad Pro 11';
  return 'iPhone 14';
}

export function generateMobileCheckCode(entity: NormalizedMobileTest): string {
  const logicalId = uniqueLogicalId('mobile', entity.name, entity.id);
  const device = playwrightDeviceFor(entity.deviceName);
  const url = entity.url || 'https://example.com';
  const tags = ['source:catchpoint', 'catchpoint:mobile', 'manual-review', ...entity.tags];
  const privateLocationsLine =
    entity.privateLocations.length > 0 ? `\n  privateLocations: ${tsStringArray(entity.privateLocations)},` : '';

  return `/**
 * Migrated from Catchpoint Mobile emulation test: ${entity.id}
 *
 * Original device: ${entity.deviceName ?? 'unknown'}
 * Mapped to Playwright device descriptor: ${device}
 *
 * !!! MANUAL REVIEW !!!
 * Confirm the Playwright device descriptor matches the behaviour you want
 * (viewport, user agent, hasTouch, isMobile). See
 * https://playwright.dev/docs/emulation#devices for the full list.
 * Check comes in deactivated.
 */
import { BrowserCheck, Frequency } from "checkly/constructs";
import { test, expect, devices } from "@playwright/test";

test.use({ ...devices["${device}"] });

test("${escapeString(entity.name)}", async ({ page }) => {
  const response = await page.goto("${escapeString(url)}");
  expect(response?.status()).toBeLessThan(400);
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
  const tests = data.entities.filter((e): e is NormalizedMobileTest => e.type === 'mobile');
  console.log('='.repeat(60));
  console.log('Checkly Mobile → BrowserCheck Generator (scaffold)');
  console.log('='.repeat(60));
  console.log(`Mobile tests: ${tests.length}`);
  if (tests.length === 0) return;
  for (const lt of ['public', 'private'] as const) {
    await mkdir(path.join(destRoot, '__checks__', 'mobile', lt), { recursive: true });
  }
  const seen = new Set<string>();
  const counts = { public: 0, private: 0 };
  for (const entity of tests) {
    const lt: 'public' | 'private' = entity.privateLocations.length > 0 ? 'private' : 'public';
    let slug = sanitizeFilename(entity.name, entity.id);
    if (seen.has(slug)) slug = `${slug}-${entity.id.slice(-8)}`;
    seen.add(slug);
    await writeFile(
      path.join(destRoot, '__checks__', 'mobile', lt, `${slug}.spec.ts`),
      generateMobileCheckCode(entity),
      'utf-8',
    );
    counts[lt]++;
  }
  console.log(`BrowserCheck (Mobile): ${counts.public + counts.private} (public ${counts.public}, private ${counts.private})`);
}

const __filename = fileURLToPath(import.meta.url);
if (typeof process.argv[1] === 'string' && path.resolve(__filename) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error('Mobile generator failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
