/**
 * Shared conversion primitives used across the SolarWinds Observability →
 * Checkly generators.
 */

const VALID_FREQUENCIES = [1, 2, 5, 10, 15, 30, 60, 120, 360, 720, 1440];

/**
 * Map a SolarWinds Observability interval (minutes) to a Checkly Frequency.
 * SWO intervals come in 1, 5, 10, 15, 30, 60 ... granularity; non-matching
 * values are rounded UP so we never widen the observation window relative
 * to the source.
 */
export function convertFrequency(minutes: number | undefined): string {
  if (!minutes || minutes <= 0) return 'EVERY_10M';
  const snapped = VALID_FREQUENCIES.find((f) => f >= minutes) ?? 1440;
  return frequencyToConstName(snapped);
}

function frequencyToConstName(minutes: number): string {
  switch (minutes) {
    case 1: return 'EVERY_1M';
    case 2: return 'EVERY_2M';
    case 5: return 'EVERY_5M';
    case 10: return 'EVERY_10M';
    case 15: return 'EVERY_15M';
    case 30: return 'EVERY_30M';
    case 60: return 'EVERY_1H';
    case 120: return 'EVERY_2H';
    case 360: return 'EVERY_6H';
    case 720: return 'EVERY_12H';
    case 1440: return 'EVERY_24H';
    default: return 'EVERY_10M';
  }
}

export function uniqueLogicalId(prefix: string, name: string, id: string): string {
  const base = sanitizeSlug(name);
  const suffix = id.replace(/[^a-zA-Z0-9]/g, '').slice(-12).toLowerCase() || 'unnamed';
  return `${prefix}-${base}-${suffix}`;
}

export function sanitizeFilename(name: string, id: string): string {
  const base = sanitizeSlug(name);
  const suffix = id.replace(/[^a-zA-Z0-9]/g, '').slice(-12).toLowerCase() || 'unnamed';
  return `${base}-${suffix}`;
}

export function sanitizeSlug(s: string): string {
  const lower = (s ?? '').toLowerCase();
  const stripped = lower
    .normalize('NFKD')
    .replace(/[^a-z0-9\s\-_]/g, '')
    .replace(/[\s\-_]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return stripped || 'unnamed-entity';
}

export function escapeString(s: string): string {
  return (s ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r');
}

export function tsStringArray(values: string[]): string {
  return `[${values.map((v) => `"${escapeString(v)}"`).join(', ')}]`;
}

/**
 * Derive Checkly degraded + max response time (ms) from a SolarWinds
 * Observability threshold. SWO sometimes expresses thresholds in seconds
 * and sometimes in ms depending on the entity; pass the pre-normalized
 * ms value from the normalizer.
 */
const HARD_RESPONSE_TIME_CEILING_MS = 30000;
const DEFAULT_HARD_RESPONSE_TIME_MS = 15000;

export function deriveResponseTimes(
  thresholds: { softMs?: number | null; hardMs?: number | null } = {},
): { max: number; degraded: number } {
  const soft = typeof thresholds.softMs === 'number' && thresholds.softMs > 0 ? thresholds.softMs : null;
  const hard = typeof thresholds.hardMs === 'number' && thresholds.hardMs > 0 ? thresholds.hardMs : null;
  const hardRaw = hard ?? soft ?? DEFAULT_HARD_RESPONSE_TIME_MS;
  const softRaw = soft ?? Math.floor(hardRaw * 0.8);
  const max = Math.min(hardRaw, HARD_RESPONSE_TIME_CEILING_MS);
  const degraded = Math.min(softRaw, Math.max(1, max - 1));
  return { max, degraded };
}
