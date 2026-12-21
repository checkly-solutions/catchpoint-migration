/**
 * Catchpoint REST API v2 client.
 *
 * Auth: OAuth2 client credentials. The client exchanges
 *   CATCHPOINT_CLIENT_ID + CATCHPOINT_CLIENT_SECRET at
 *   /ui/api/token for a short-lived bearer token, then sends the token on
 *   every request. Tokens are cached until a minute before expiry.
 *
 * Throttling: a 200ms gap between requests so bursts don't trip rate limits.
 *
 * Pagination: listAll walks response.pagination.nextPage until it is absent.
 *
 * Reference: https://docs.catchpoint.com/docs/rest-api-v2-guide
 */

import type {
  CatchpointAlertGroup,
  CatchpointContact,
  CatchpointNode,
  CatchpointNodeGroup,
  CatchpointTest,
} from './types.ts';

export interface CatchpointClientOptions {
  clientId: string;
  clientSecret: string;
  apiHost?: string;
  /** Minimum ms between requests. Defaults to 200ms. */
  throttleMs?: number;
}

interface TokenCache {
  token: string;
  expiresAt: number;
}

export class CatchpointClient {
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly apiHost: string;
  private readonly throttleMs: number;
  private tokenCache: TokenCache | null = null;
  private lastRequestAt = 0;

  constructor(opts: CatchpointClientOptions) {
    if (!opts.clientId) throw new Error('CatchpointClient: clientId is required');
    if (!opts.clientSecret) throw new Error('CatchpointClient: clientSecret is required');
    this.clientId = opts.clientId;
    this.clientSecret = opts.clientSecret;
    this.apiHost = opts.apiHost ?? 'io.catchpoint.com';
    this.throttleMs = opts.throttleMs ?? 200;
  }

  /* ---------- token + request plumbing ---------- */

  private async getToken(): Promise<string> {
    const now = Date.now();
    if (this.tokenCache && this.tokenCache.expiresAt - 60_000 > now) {
      return this.tokenCache.token;
    }
    const resp = await fetch(`https://${this.apiHost}/ui/api/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: this.clientId,
        client_secret: this.clientSecret,
      }).toString(),
    });
    if (!resp.ok) {
      const body = await resp.text().catch(() => '');
      throw new Error(`Catchpoint token exchange failed: ${resp.status} ${resp.statusText} — ${body.slice(0, 300)}`);
    }
    const payload = (await resp.json()) as { access_token: string; expires_in?: number };
    if (!payload.access_token) {
      throw new Error('Catchpoint token exchange returned no access_token');
    }
    const expiresIn = typeof payload.expires_in === 'number' ? payload.expires_in : 3600;
    this.tokenCache = {
      token: payload.access_token,
      expiresAt: now + expiresIn * 1000,
    };
    return payload.access_token;
  }

  private async throttle(): Promise<void> {
    const now = Date.now();
    const wait = this.lastRequestAt + this.throttleMs - now;
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastRequestAt = Date.now();
  }

  private async request<T>(method: string, path: string, query?: Record<string, string | number>): Promise<T> {
    await this.throttle();
    const token = await this.getToken();
    const url = new URL(`https://${this.apiHost}/api${path.startsWith('/') ? path : `/${path}`}`);
    if (query) for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
    const resp = await fetch(url.toString(), {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    });
    if (!resp.ok) {
      const body = await resp.text().catch(() => '');
      throw new Error(`Catchpoint ${method} ${url.pathname}: ${resp.status} ${resp.statusText} — ${body.slice(0, 300)}`);
    }
    return (await resp.json()) as T;
  }

  /**
   * Walk every page of a Catchpoint list endpoint.
   * Catchpoint v2 wraps lists as `{ data: T[], pagination: { nextPage?: string } }`;
   * a nextPage may be a full URL or just a cursor, so we support both.
   */
  private async listAll<T>(path: string, query?: Record<string, string | number>): Promise<T[]> {
    const items: T[] = [];
    let cursor: string | undefined;
    let pageNumber = 1;
    const MAX_PAGES = 200;
    while (pageNumber <= MAX_PAGES) {
      const q = { ...(query ?? {}) };
      if (cursor) q.cursor = cursor;
      const payload = await this.request<{
        data?: T[];
        items?: T[];
        results?: T[];
        pagination?: { nextPage?: string | null; cursor?: string | null };
      }>('GET', path, q);
      const chunk = payload.data ?? payload.items ?? payload.results ?? [];
      items.push(...chunk);
      const nextRaw = payload.pagination?.nextPage ?? payload.pagination?.cursor ?? null;
      if (!nextRaw) break;
      // If the API returns an absolute URL, pull out just its cursor param.
      if (nextRaw.startsWith('http')) {
        try {
          const parsed = new URL(nextRaw);
          cursor = parsed.searchParams.get('cursor') ?? undefined;
          if (!cursor) break;
        } catch {
          break;
        }
      } else {
        cursor = nextRaw;
      }
      pageNumber += 1;
    }
    return items;
  }

  /* ---------- public listing API ---------- */

  async listTests(): Promise<CatchpointTest[]> {
    const summaries = await this.listAll<CatchpointTest>('/v2/tests');
    // The list endpoint returns summaries; hydrate each test with its full
    // configuration so generators have the request/validation/node detail.
    const detailed: CatchpointTest[] = [];
    for (const summary of summaries) {
      try {
        const full = await this.request<{ data?: CatchpointTest } | CatchpointTest>(
          'GET',
          `/v2/tests/${summary.id}`,
        );
        const unwrapped = 'data' in (full as object) && (full as { data?: CatchpointTest }).data
          ? (full as { data: CatchpointTest }).data
          : (full as CatchpointTest);
        detailed.push({ ...summary, ...unwrapped });
      } catch (err) {
        console.warn(`  ! Failed to hydrate test ${summary.id} (${summary.name ?? 'unnamed'}): ${err instanceof Error ? err.message : err}`);
        detailed.push(summary);
      }
    }
    return detailed;
  }

  async listNodes(): Promise<CatchpointNode[]> {
    return this.safeList<CatchpointNode>('/v2/nodes');
  }

  async listNodeGroups(): Promise<CatchpointNodeGroup[]> {
    return this.safeList<CatchpointNodeGroup>('/v2/node-groups');
  }

  async listContacts(): Promise<CatchpointContact[]> {
    return this.safeList<CatchpointContact>('/v2/contacts');
  }

  async listAlertGroups(): Promise<CatchpointAlertGroup[]> {
    return this.safeList<CatchpointAlertGroup>('/v2/alert-groups');
  }

  /**
   * Wrapper that swallows 403/404 on optional endpoints so the pipeline keeps
   * going on accounts without full API scope.
   */
  private async safeList<T>(path: string): Promise<T[]> {
    try {
      return await this.listAll<T>(path);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('403') || msg.includes('404')) {
        console.warn(`  ! ${path} returned ${msg.includes('403') ? '403' : '404'}; continuing without it`);
        return [];
      }
      throw err;
    }
  }
}
