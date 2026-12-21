/**
 * Step 09: Build the alert plan and emit default_resources/alertChannels.ts
 * from Catchpoint Alert Groups + Contacts.
 *
 * Reads:
 *   exports/alert-groups.json
 *   exports/contacts.json
 *   exports/normalized-entities.json  (for per-entity subscription mapping)
 *
 * Writes:
 *   default_resources/alertChannels.ts
 *   exports/alert-plan.json
 *   exports/alert-channel-mapping.json
 *
 * Catchpoint Alert Groups bundle contacts (email + sms/phone) and webhook
 * integrations. Each test references alert groups by ID. We expand the
 * references down to the service / contact level, dedupe by target, and
 * emit a native Checkly construct per integration type.
 */

import 'dotenv/config';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getExportsDir, getOutputRoot } from './shared/output-config.ts';
import { escapeString } from './shared/utils.ts';
import type {
  AlertChannelSpec,
  AlertPlan,
  CatchpointAlertGroup,
  CatchpointContact,
  NormalizedEntity,
  NormalizedExportFile,
} from './shared/types.ts';

function sanitizeVarName(raw: string): string {
  const base = (raw ?? '').replace(/[^a-zA-Z0-9]/g, '_').replace(/^_+|_+$/g, '').replace(/_+/g, '_');
  if (!base) return 'channel';
  if (/^[0-9]/.test(base)) return `channel_${base}`;
  return base;
}

function sanitizeLogicalId(raw: string): string {
  return (raw ?? '').toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 64) || 'channel';
}

function classifyWebhook(type: string | undefined): AlertChannelSpec['kind'] {
  const t = (type ?? '').toLowerCase();
  if (t.includes('slack')) return 'slack';
  if (t.includes('pagerduty') || t.includes('pager-duty')) return 'pagerduty';
  if (t.includes('opsgenie')) return 'opsgenie';
  if (t.includes('teams') || t.includes('msteams')) return 'msteams';
  if (t.includes('incident.io') || t.includes('incidentio')) return 'incidentio';
  return 'webhook';
}

export function buildAlertPlan(inputs: {
  alertGroups: CatchpointAlertGroup[];
  contacts: CatchpointContact[];
  entities: NormalizedEntity[];
}): AlertPlan {
  const warnings: string[] = [];
  const contactById = new Map(inputs.contacts.map((c) => [c.id, c] as const));
  const groupById = new Map(inputs.alertGroups.map((g) => [g.id, g] as const));

  const channels = new Map<string, AlertChannelSpec>();
  const usedVarNames = new Set<string>();
  const seenEmail = new Set<string>();
  const seenPhone = new Set<string>();

  function ensureUniqueVar(base: string): string {
    let candidate = sanitizeVarName(base);
    let suffix = 2;
    while (usedVarNames.has(candidate)) candidate = `${sanitizeVarName(base)}_${suffix++}`;
    usedVarNames.add(candidate);
    return candidate;
  }

  function addContact(contact: CatchpointContact): string[] {
    const vars: string[] = [];
    const email = contact.email?.trim().toLowerCase();
    if (email && !seenEmail.has(email)) {
      seenEmail.add(email);
      const key = `email:${email}`;
      if (!channels.has(key)) {
        const varName = ensureUniqueVar(`email_${contact.name ?? email}`);
        channels.set(key, {
          varName,
          logicalId: sanitizeLogicalId(`email-${contact.name ?? email}`),
          kind: 'email',
          address: email,
          sourceId: String(contact.id),
          sourceName: contact.name,
          entityIds: [],
          placeholder: false,
          warnings: [],
        });
      }
      vars.push(channels.get(key)!.varName);
    }
    const phone = (contact.smsNumber ?? contact.phone ?? '').trim();
    if (phone && !seenPhone.has(phone)) {
      seenPhone.add(phone);
      const key = `sms:${phone}`;
      if (!channels.has(key)) {
        const varName = ensureUniqueVar(`sms_${contact.name ?? phone}`);
        channels.set(key, {
          varName,
          logicalId: sanitizeLogicalId(`sms-${contact.name ?? phone}`),
          kind: 'sms',
          phoneNumber: phone,
          sourceId: String(contact.id),
          sourceName: contact.name,
          entityIds: [],
          placeholder: false,
          warnings: [],
        });
      }
      vars.push(channels.get(key)!.varName);
    }
    return vars;
  }

  function addWebhook(gid: number, hook: NonNullable<CatchpointAlertGroup['webhooks']>[number]): string | null {
    const kind = classifyWebhook(hook.type);
    const key = `wh:${gid}:${hook.id ?? hook.name ?? hook.url ?? kind}`;
    const existing = channels.get(key);
    if (existing) return existing.varName;
    const serviceWarnings: string[] = [];
    const needsUrl = kind === 'webhook' || kind === 'slack' || kind === 'msteams' || kind === 'incidentio';
    const missingUrl = needsUrl && !hook.url;
    const serviceKey = kind === 'pagerduty' ? hook.serviceKey ?? hook.apiKey : undefined;
    const apiKey = kind === 'opsgenie' || kind === 'incidentio' ? hook.apiKey : undefined;
    const missingKey =
      (kind === 'pagerduty' && !serviceKey) ||
      ((kind === 'opsgenie' || kind === 'incidentio') && !apiKey);
    const placeholder = missingUrl || missingKey;
    if (missingUrl) {
      serviceWarnings.push(`${kind.toUpperCase()} webhook on alert group ${gid}: no URL; fill in before deploying.`);
    }
    if (missingKey) {
      serviceWarnings.push(
        `${kind.toUpperCase()} webhook on alert group ${gid}: no ${kind === 'pagerduty' ? 'service key' : 'API key'}; fill in before deploying.`,
      );
    }
    const varName = ensureUniqueVar(`${kind}_${hook.name ?? hook.id ?? gid}`);
    channels.set(key, {
      varName,
      logicalId: sanitizeLogicalId(`${kind}-${hook.name ?? hook.id ?? gid}`),
      kind,
      url: hook.url,
      serviceKey,
      apiKey,
      priority: kind === 'opsgenie' ? 'P3' : undefined,
      region: kind === 'opsgenie' ? 'US' : undefined,
      sourceId: String(hook.id ?? `wh-${gid}`),
      sourceName: hook.name,
      entityIds: [],
      placeholder,
      warnings: serviceWarnings,
    });
    return varName;
  }

  const entitySubscriptions: AlertPlan['entitySubscriptions'] = [];
  for (const entity of entities(inputs.entities)) {
    const channelVars: string[] = [];
    for (const gid of entity.alertGroupIds) {
      const group = groupById.get(gid);
      if (!group) continue;
      for (const contactId of group.contactIds ?? []) {
        const contact = contactById.get(contactId);
        if (!contact) continue;
        for (const v of addContact(contact)) {
          if (!channelVars.includes(v)) channelVars.push(v);
        }
      }
      for (const hook of group.webhooks ?? []) {
        const v = addWebhook(gid, hook);
        if (v && !channelVars.includes(v)) channelVars.push(v);
      }
    }
    // Attach subscribed entities back to each channel for downstream mapping.
    for (const v of channelVars) {
      const ch = Array.from(channels.values()).find((c) => c.varName === v);
      if (ch && !ch.entityIds.includes(entity.id)) ch.entityIds.push(entity.id);
    }
    entitySubscriptions.push({ id: entity.id, name: entity.name, channelVars });
  }

  return {
    generatedAt: new Date().toISOString(),
    channels: Array.from(channels.values()).sort((a, b) => a.varName.localeCompare(b.varName)),
    entitySubscriptions,
    warnings,
  };
}

function entities(list: NormalizedEntity[]): NormalizedEntity[] {
  return list;
}

export function renderAlertChannelsTs(plan: AlertPlan): string {
  const imports = new Set<string>();
  const decls: string[] = [];
  for (const ch of plan.channels) {
    const sourceLabel = escapeString(ch.sourceName ?? ch.varName);
    switch (ch.kind) {
      case 'email':
        imports.add('EmailAlertChannel');
        decls.push(
          `export const ${ch.varName} = new EmailAlertChannel("${ch.logicalId}", {
  address: "${escapeString(ch.address ?? '')}",
  sendRecovery: true,
  sendFailure: true,
  sendDegraded: false,
});`,
        );
        break;
      case 'sms':
        imports.add('SmsAlertChannel');
        decls.push(
          `export const ${ch.varName} = new SmsAlertChannel("${ch.logicalId}", {
  phoneNumber: "${escapeString(ch.phoneNumber ?? '')}",
  sendRecovery: true,
  sendFailure: true,
});`,
        );
        break;
      case 'slack':
        imports.add('SlackAlertChannel');
        decls.push(
          `export const ${ch.varName} = new SlackAlertChannel("${ch.logicalId}", {
  url: new URL("${escapeString(ch.url ?? 'https://hooks.slack.com/TODO')}"),
  channel: "#alerts",
  sendRecovery: true,
  sendFailure: true,
});`,
        );
        break;
      case 'pagerduty':
        imports.add('PagerdutyAlertChannel');
        decls.push(
          `export const ${ch.varName} = new PagerdutyAlertChannel("${ch.logicalId}", {
  // PagerDuty integration ported from Catchpoint: ${sourceLabel}
  ${ch.serviceKey ? '' : '// TODO: fill in the PagerDuty service key (install the Checkly PagerDuty integration to obtain it).\n  '}serviceKey: "${escapeString(ch.serviceKey ?? 'TODO_PAGERDUTY_SERVICE_KEY')}",
  serviceName: "${sourceLabel}",
  sendRecovery: true,
  sendFailure: true,
});`,
        );
        break;
      case 'opsgenie':
        imports.add('OpsgenieAlertChannel');
        decls.push(
          `export const ${ch.varName} = new OpsgenieAlertChannel("${ch.logicalId}", {
  // Opsgenie integration ported from Catchpoint: ${sourceLabel}
  name: "${sourceLabel}",
  ${ch.apiKey ? '' : '// TODO: fill in the Opsgenie API key.\n  '}apiKey: "${escapeString(ch.apiKey ?? 'TODO_OPSGENIE_API_KEY')}",
  region: "${ch.region ?? 'US'}",
  priority: "${ch.priority ?? 'P3'}",
  sendRecovery: true,
  sendFailure: true,
});`,
        );
        break;
      case 'msteams':
        imports.add('MSTeamsAlertChannel');
        decls.push(
          `export const ${ch.varName} = new MSTeamsAlertChannel("${ch.logicalId}", {
  // MS Teams integration ported from Catchpoint: ${sourceLabel}
  name: "${sourceLabel}",
  ${ch.url ? '' : '// TODO: fill in the MS Teams webhook URL.\n  '}url: "${escapeString(ch.url ?? 'https://outlook.office.com/webhook/TODO')}",
  sendRecovery: true,
  sendFailure: true,
});`,
        );
        break;
      case 'incidentio':
        imports.add('IncidentioAlertChannel');
        decls.push(
          `export const ${ch.varName} = new IncidentioAlertChannel("${ch.logicalId}", {
  // Incident.io integration ported from Catchpoint: ${sourceLabel}
  name: "${sourceLabel}",
  ${ch.url ? '' : '// TODO: fill in the Incident.io webhook URL.\n  '}url: "${escapeString(ch.url ?? 'https://api.incident.io/v2/alert_events/http/TODO')}",
  ${ch.apiKey ? '' : '// TODO: fill in the Incident.io API key.\n  '}apiKey: "${escapeString(ch.apiKey ?? 'TODO_INCIDENTIO_API_KEY')}",
  sendRecovery: true,
  sendFailure: true,
});`,
        );
        break;
      default:
        imports.add('WebhookAlertChannel');
        decls.push(
          `export const ${ch.varName} = new WebhookAlertChannel("${ch.logicalId}", {
  // Webhook integration from Catchpoint: ${sourceLabel}
  // ${ch.placeholder ? 'TODO: fill in the real webhook URL before deploying.' : 'Verify the webhook URL matches the Checkly payload shape.'}
  name: "${sourceLabel}",
  url: new URL("${escapeString(ch.url ?? 'https://example.com/webhook/TODO')}"),
  method: "POST",
  sendRecovery: true,
  sendFailure: true,
});`,
        );
        break;
    }
  }
  const importList = Array.from(imports).sort().join(',\n  ');
  const varList = plan.channels.map((c) => `  ${c.varName}`).join(',\n');
  return `/**
 * Alert channels generated from Catchpoint Alert Groups + Contacts.
 * Generated by step 09 — do not edit by hand. Re-run \`npm run generate:alerts\`
 * after changing the Catchpoint alert configuration.
 */
import {
${importList ? `  ${importList},\n` : ''}} from "checkly/constructs";

${decls.join('\n\n')}

export const alertChannels = [
${varList}
];
`;
}

async function readJsonSafe<T>(filePath: string, fallback: T): Promise<T> {
  if (!existsSync(filePath)) return fallback;
  try {
    return JSON.parse(await readFile(filePath, 'utf-8')) as T;
  } catch {
    return fallback;
  }
}

async function main(): Promise<void> {
  const outputRoot = await getOutputRoot();
  const exportsDir = await getExportsDir();
  const alertGroups = await readJsonSafe<CatchpointAlertGroup[]>(path.join(exportsDir, 'alert-groups.json'), []);
  const contacts = await readJsonSafe<CatchpointContact[]>(path.join(exportsDir, 'contacts.json'), []);
  const normalized = await readJsonSafe<NormalizedExportFile>(
    path.join(exportsDir, 'normalized-entities.json'),
    { convertedAt: '', count: 0, entities: [], skipped: [] },
  );

  console.log('='.repeat(60));
  console.log('Alert Channel Plan');
  console.log('='.repeat(60));
  console.log(`  alert groups: ${alertGroups.length}`);
  console.log(`  contacts:     ${contacts.length}`);
  console.log(`  entities:     ${normalized.entities.length}`);

  const plan = buildAlertPlan({ alertGroups, contacts, entities: normalized.entities });

  await mkdir(path.join(outputRoot, 'default_resources'), { recursive: true });
  await writeFile(path.join(outputRoot, 'default_resources', 'alertChannels.ts'), renderAlertChannelsTs(plan), 'utf-8');
  await writeFile(path.join(exportsDir, 'alert-plan.json'), JSON.stringify(plan, null, 2) + '\n');
  await writeFile(path.join(exportsDir, 'alert-channel-mapping.json'), JSON.stringify(plan.entitySubscriptions, null, 2) + '\n');

  const placeholderCount = plan.channels.filter((c) => c.placeholder).length;
  console.log('');
  console.log(`  channels emitted: ${plan.channels.length}`);
  if (placeholderCount > 0) console.log(`  placeholders needing attention: ${placeholderCount}`);
  console.log(`  wrote default_resources/alertChannels.ts`);
  console.log(`  wrote exports/alert-plan.json`);
  console.log(`  wrote exports/alert-channel-mapping.json`);
}

const __filename = fileURLToPath(import.meta.url);
if (typeof process.argv[1] === 'string' && path.resolve(__filename) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error('Alert channel generation failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
