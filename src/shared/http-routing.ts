/**
 * Decides whether a Catchpoint web test maps to a UrlMonitor (the simplest
 * Checkly check) or to an ApiCheck (full HTTP assertion surface).
 *
 * The migration report (step 10) calls this same predicate so the CSV
 * mapping and the generated code never drift.
 *
 * A UrlMonitor fits a web test that:
 *   - uses GET
 *   - sends no custom headers
 *   - sends no body
 *   - uses no auth (basic or bearer)
 *   - has no content assertion (only status code)
 *
 * Everything else routes to ApiCheck. API tests ALWAYS go to ApiCheck.
 */

import type { NormalizedApiTest, NormalizedWebTest } from './types.ts';

export function shouldBeUrlMonitor(test: NormalizedWebTest | NormalizedApiTest): boolean {
  if (test.type !== 'web') return false;
  if ((test.method ?? 'GET').toUpperCase() !== 'GET') return false;
  if ((test.headers?.length ?? 0) > 0) return false;
  if (test.body && test.body.length > 0) return false;
  if (test.basicAuth) return false;
  if ('bearerToken' in test && test.bearerToken) return false;
  if ((test.contentAssertions?.length ?? 0) > 0) return false;
  return true;
}
