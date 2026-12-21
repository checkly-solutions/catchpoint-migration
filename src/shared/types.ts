/**
 * Catchpoint → Checkly migrator type shapes.
 *
 * Covers:
 *   - Raw Catchpoint API payload shapes the client returns (loose: many
 *     optional fields, since the Catchpoint v2 API is permissive).
 *   - Normalized entity shapes that every generator reads from
 *     normalized-entities.json.
 *   - Alert plan shapes shared with step 09.
 *
 * Catchpoint API reference: https://docs.catchpoint.com/docs/rest-api-v2-guide
 * Test-type enumeration:    https://docs.catchpoint.com/docs/rest-api-enumeration
 */

/* ---------- raw Catchpoint shapes ---------- */

/**
 * Catchpoint test types this migrator understands. Catchpoint identifies
 * tests by a numeric typeId AND a string typeName; both are captured in the
 * raw payload. We keep our own enum rather than the numeric IDs so a
 * Catchpoint rename or re-number can be remapped in one place.
 */
export type CatchpointTestType =
  | 'web'          // Object or Web Page test (HTTP GET/POST, headers, assertions)
  | 'api'          // API test (possibly multi-step)
  | 'transaction'  // Scripted browser (Selenium-like DSL)
  | 'dns'          // DNS lookup test
  | 'ping'         // ICMP ping
  | 'traceroute'   // Traceroute
  | 'ssl'          // SSL certificate test
  | 'playback'     // Streaming media / HLS / DASH
  | 'mobile'       // Mobile device emulation
  | 'unknown';

/**
 * Raw shape of a Catchpoint test as returned by GET /v2/tests/{id}. Fields
 * vary wildly by test type, so everything optional and an open index so the
 * generator can dip into the raw blob for a field the normalizer missed.
 */
export interface CatchpointTest {
  id: number;
  name?: string;
  description?: string;
  monitor?: { id: number; name?: string };
  /** Catchpoint's own typeId (see rest-api-enumeration). */
  type?: { id: number; name?: string };
  status?: { id: number; name?: string };
  /** Frequency (seconds). */
  schedule?: { frequency?: { value?: number; unit?: string } };
  /** Human-visible labels. */
  labels?: Array<{ name?: string; value?: string }>;
  /** Product/folder the test lives under. */
  productId?: number;
  folderId?: number;
  /** Test subject — URL for web/api, hostname for dns/ping/ssl, etc. */
  subject?: string;
  /** Specific test request details — present for web/api. */
  request?: {
    method?: string;
    url?: string;
    headers?: Array<{ name?: string; value?: string }>;
    body?: string;
    authentication?: {
      type?: string;
      username?: string;
      password?: string;
    };
  };
  /** Validators / assertions. */
  validations?: Array<{
    type?: string;
    operator?: string;
    value?: string;
    source?: string;
  }>;
  /** Nodes / node groups this test runs on. */
  nodes?: {
    nodeIds?: number[];
    nodeGroupIds?: number[];
  };
  /** DNS-specific: record type and server. */
  dns?: {
    recordType?: string;
    server?: string;
    expectedAnswer?: string;
  };
  /** SSL-specific: warn-at-days. */
  ssl?: {
    warningThreshold?: number;
  };
  /** Mobile-specific: device profile. */
  mobile?: {
    deviceId?: number;
    deviceName?: string;
  };
  /** Transaction-specific: script lives in the raw body. */
  script?: string;
  /** Alert group IDs assigned to this test. */
  alertGroupIds?: number[];
  [extraKey: string]: unknown;
}

/** Catchpoint node (test execution location). */
export interface CatchpointNode {
  id: number;
  name?: string;
  isPrivate?: boolean;
  /** Geographic location, when Catchpoint provides it. */
  city?: string;
  countryCode?: string;
  [extraKey: string]: unknown;
}

/** Catchpoint node group (named bundle of nodes). */
export interface CatchpointNodeGroup {
  id: number;
  name?: string;
  nodeIds?: number[];
  [extraKey: string]: unknown;
}

/** Catchpoint contact (alert recipient). */
export interface CatchpointContact {
  id: number;
  name?: string;
  email?: string;
  phone?: string;
  smsNumber?: string;
  [extraKey: string]: unknown;
}

/**
 * Catchpoint alert group. Tests subscribe to alert groups by ID; alert groups
 * subscribe contacts AND webhook integrations.
 */
export interface CatchpointAlertGroup {
  id: number;
  name?: string;
  contactIds?: number[];
  /** Webhook integrations referenced by the alert group. */
  webhooks?: Array<{
    id?: number;
    name?: string;
    type?: string;       // 'slack' | 'pagerduty' | 'opsgenie' | 'msteams' | 'webhook' | ...
    url?: string;
    serviceKey?: string;
    apiKey?: string;
  }>;
  [extraKey: string]: unknown;
}

/**
 * Top-level export written by step 01.
 */
export interface CatchpointExportFile {
  exportedAt: string;
  apiHost: string;
  tests: CatchpointTest[];
  nodes: CatchpointNode[];
  nodeGroups: CatchpointNodeGroup[];
  contacts: CatchpointContact[];
  alertGroups: CatchpointAlertGroup[];
}

/* ---------- normalized shapes ---------- */

export type SupportedMonitorType = CatchpointTestType;

export interface NormalizedBase {
  id: string;
  name: string;
  type: SupportedMonitorType;
  activated: boolean;
  frequency: number;
  tags: string[];
  /** Node names (not IDs) mapped to Checkly-side private location slugs. */
  privateLocations: string[];
  /** Alert group IDs this test subscribes to. */
  alertGroupIds: number[];
  /** Raw Catchpoint test for generators that need fields beyond the normalizer. */
  raw: CatchpointTest;
}

export interface NormalizedWebTest extends NormalizedBase {
  type: 'web';
  url: string;
  method: string;
  headers: Array<{ name: string; value: string }>;
  body?: string;
  basicAuth?: { username: string; password: string };
  contentAssertions: string[];
  expectedStatusCode?: number;
}

export interface NormalizedApiTest extends NormalizedBase {
  type: 'api';
  url: string;
  method: string;
  headers: Array<{ name: string; value: string }>;
  body?: string;
  basicAuth?: { username: string; password: string };
  bearerToken?: string;
  contentAssertions: string[];
  expectedStatusCode?: number;
}

export interface NormalizedDnsTest extends NormalizedBase {
  type: 'dns';
  hostname: string;
  recordType: string;
  nameServer?: string;
  expectedAnswer?: string;
}

export interface NormalizedPingTest extends NormalizedBase {
  type: 'ping';
  hostname: string;
  ipFamily?: 'IPv4' | 'IPv6';
}

export interface NormalizedTracerouteTest extends NormalizedBase {
  type: 'traceroute';
  hostname: string;
}

export interface NormalizedSslTest extends NormalizedBase {
  type: 'ssl';
  hostname: string;
  port?: number;
  warningDays?: number;
}

export interface NormalizedTransactionTest extends NormalizedBase {
  type: 'transaction';
  startUrl?: string;
  script: string;
}

export interface NormalizedMobileTest extends NormalizedBase {
  type: 'mobile';
  url: string;
  deviceName?: string;
}

export type NormalizedEntity =
  | NormalizedWebTest
  | NormalizedApiTest
  | NormalizedDnsTest
  | NormalizedPingTest
  | NormalizedTracerouteTest
  | NormalizedSslTest
  | NormalizedTransactionTest
  | NormalizedMobileTest;

export interface NormalizedExportFile {
  convertedAt: string;
  count: number;
  entities: NormalizedEntity[];
  skipped: Array<{
    id: number;
    name?: string;
    reason: string;
    rawType?: string;
  }>;
}

/* ---------- alerting shapes ---------- */

export interface AlertChannelSpec {
  varName: string;
  logicalId: string;
  kind: 'email' | 'sms' | 'slack' | 'pagerduty' | 'opsgenie' | 'msteams' | 'incidentio' | 'webhook';
  address?: string;
  phoneNumber?: string;
  url?: string;
  serviceKey?: string;
  apiKey?: string;
  region?: 'US' | 'EU';
  priority?: 'P1' | 'P2' | 'P3' | 'P4' | 'P5';
  sourceId: string;
  sourceName?: string;
  entityIds: string[];
  placeholder: boolean;
  warnings: string[];
}

export interface AlertPlan {
  generatedAt: string;
  channels: AlertChannelSpec[];
  entitySubscriptions: Array<{ id: string; name: string; channelVars: string[] }>;
  warnings: string[];
}
