#!/usr/bin/env node

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import { check } from './lib/arguments.js';
import * as monitors from './lib/monitors.js';
import * as notifications from './lib/notifications.js';
import { redact } from './lib/secrets.js';
import { TOOLS, getTool } from './lib/tools.js';

// The same text as INSTRUCTIONS in the hosted server
const INSTRUCTIONS = 'UptyBots watches websites, APIs, hosts, ports, SSL certificates, domain registrations and scheduled jobs, '
  + 'and sends an alert when one fails. These tools read monitors, incidents and statistics, and create or change the monitors and '
  + 'alerts of the signed-in account. Most of them take a monitor id, which list_monitors returns. Times are in UTC. Passwords, '
  + 'tokens and header values are shown as "[redacted]".';

const server = new McpServer(
  { name: 'UptyBots', title: 'UptyBots', version: '1.6.1' },
  { instructions: INSTRUCTIONS },
);

// ─── TOOLS ────────────────────────────────────────────────────────

const HANDLERS = {
  list_monitors: monitors.listMonitors,
  get_monitor: ({ id }) => monitors.getMonitor(id),
  list_tags: () => monitors.listRows('/api/target/tags'),
  create_http_monitor: (args) => monitors.createMonitor('HTTP', args),
  create_api_monitor: (args) => monitors.createMonitor('API', args),
  create_ping_monitor: (args) => monitors.createMonitor('PING', args),
  create_port_monitor: (args) => monitors.createMonitor('PORT', args),
  create_ssl_monitor: (args) => monitors.createMonitor('SSL', args),
  create_domain_monitor: (args) => monitors.createMonitor('DOMAIN', args),
  create_heartbeat_monitor: (args) => monitors.createMonitor('HEARTBEAT', args),
  duplicate_monitor: monitors.duplicateMonitor,
  update_monitor: monitors.updateMonitor,
  bulk_update_monitors: monitors.bulkUpdate,
  pause_monitor: ({ id }) => monitors.toggleMonitor(id, false),
  resume_monitor: ({ id }) => monitors.toggleMonitor(id, true),
  delete_monitor: ({ id }) => monitors.deleteMonitor(id),
  reset_monitor_statistics: ({ id }) => monitors.resetStatistics(id),
  get_status_badge: ({ id }) => monitors.getBadges(id),
  list_status_pages: () => monitors.listRows('/api/user/status-pages'),
  create_status_page: monitors.createStatusPage,
  update_status_page: monitors.updateStatusPage,
  delete_status_page: ({ id }) => monitors.deleteStatusPage(id),
  get_incidents: monitors.getIncidents,
  get_stats_hourly: (args) => monitors.getStatistics('/api/target_stats_hourlies', args),
  get_stats_daily: (args) => monitors.getStatistics('/api/target_stats_dailies', args),
  get_notifications: monitors.getNotifications,
  mark_notifications_read: ({ ids, isRead }) => notifications.markRead(ids, isRead),
  delete_notifications: ({ ids }) => notifications.deleteNotifications(ids),
  get_notification_settings: notifications.getSettings,
  update_notification_settings: notifications.updateSettings,
  connect_telegram: notifications.connectTelegram,
  update_webhook: notifications.updateWebhook,
  delete_webhook: notifications.deleteWebhook,
  send_test_notification: ({ channel }) => notifications.sendTest(channel),
  get_webhook_deliveries: ({ page }) => notifications.getDeliveries(page),
  resend_webhook: ({ id }) => notifications.resend(id),
};

server.server.registerCapabilities({ tools: { listChanged: false } });

server.server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: TOOLS }));

server.server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const tool = getTool(params.name);
  if (!tool) throw new McpError(ErrorCode.InvalidParams, `Unknown tool "${params.name}".`);

  try {
    const data = redact(await HANDLERS[tool.name](check(tool.inputSchema, params.arguments ?? {})));

    // Every tool declares an outputSchema, and the spec then requires the same payload as
    // structuredContent; the text block stays for clients older than 2025-06-18, which know nothing else.
    return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], structuredContent: data };
  } catch (e) {
    // The rules of the settings are shared by the tools that create a monitor and the one that changes it
    const creates = tool.name.startsWith('create_') || tool.name === 'duplicate_monitor';
    const message = creates ? e.message.replace('Nothing was changed.', 'Nothing was created.') : e.message;
    return { content: [{ type: 'text', text: `Error: ${message}` }], isError: true };
  }
});

// ─── PROMPTS ──────────────────────────────────────────────────────
//
// The same five templates as the remote server's app/src/Service/Mcp/PromptRegistry.php,
// word for word, for the same reason the tool text is shared: an assistant that switches
// between the hosted server and this one must get the same starting sentence.
//
// None of them is a capability of its own. Each is a phrasing of something the tools
// above already do, worded the way those tools actually answer it - naming the tool and
// the arguments that matter.

// Each description is used twice, in the listing and in the expansion, so it lives in one
// place. prompts/get carries it because the spec allows it and the remote server sends it.
const PROMPT_DESCRIPTIONS = {
  status_check: 'Check every monitor for current failures and summarise what is broken.',
  uptime_report: 'Summarise uptime and response times over a period, worst performers first.',
  incident_review: 'Dig into the recent failures of one monitor and characterise the pattern.',
  expiry_audit: 'List SSL certificates and domains by how soon they expire.',
  setup_monitor: 'Pick the right monitor type for a target and create it.',
};

// {{placeholders}} are filled from the arguments the client passed. An optional argument
// left out falls back to the default named in its own description; anything still
// unreplaced is blanked, because a literal brace would read as text to the model.
const fill = (lines, values = {}) => {
  let text = lines.join('\n');
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== null && String(value) !== '') {
      text = text.split(`{{${key}}}`).join(String(value));
    }
  }
  return text.replace(/\{\{[a-z_]+\}\}/g, '');
};

const expand = (name, lines, values) => ({
  description: PROMPT_DESCRIPTIONS[name],
  messages: [{ role: 'user', content: { type: 'text', text: fill(lines, values) } }],
});

server.registerPrompt(
  'status_check',
  {
    title: 'What is down right now',
    description: PROMPT_DESCRIPTIONS.status_check,
  },
  () => expand('status_check', [
    'Check the current state of my UptyBots monitors.',
    '',
    'Call list_monitors with status "down" to see what is failing, then',
    'list_monitors with no filter so you know how many monitors exist in',
    'total. For each failing monitor, call get_incidents to find when the',
    'failure started and what the error was.',
    '',
    'Answer with the failures first: monitor name, what broke, and since',
    'when. If nothing is down, say so in one line and give the total number',
    'of monitors being watched.',
  ])
);

server.registerPrompt(
  'uptime_report',
  {
    title: 'Uptime report',
    description: PROMPT_DESCRIPTIONS.uptime_report,
    argsSchema: {
      days: z.string().optional().describe('How many days back to report on. Defaults to 7.'),
    },
  },
  ({ days }) => expand('uptime_report', [
    'Build an uptime report for my UptyBots monitors covering the last',
    '{{days}} days.',
    '',
    'Call list_monitors to get the monitors, then get_stats_daily for each',
    'one over that period. Where a monitor looks unstable, call',
    'get_stats_hourly on it to see whether the failures cluster at a',
    'particular time of day.',
    '',
    'Lead with the worst uptime percentage, not with a list in alphabetical',
    'order. Include average and maximum response time where it explains the',
    'number. Say plainly if a monitor has too little history to judge.',
  ], { days: days ?? '7' })
);

server.registerPrompt(
  'incident_review',
  {
    title: 'Investigate an incident',
    description: PROMPT_DESCRIPTIONS.incident_review,
    argsSchema: {
      monitor: z.string().describe('Name or id of the monitor to investigate.'),
    },
  },
  ({ monitor }) => expand('incident_review', [
    'Investigate the recent failures of the UptyBots monitor "{{monitor}}".',
    '',
    'Find it with list_monitors, then get_monitor for its configuration and',
    'get_incidents for its failure history: when each outage began and how',
    'long it lasted. Use get_stats_hourly around the incidents to see whether',
    'response times degraded before the monitor went down.',
    '',
    'Tell me what the pattern is: a single outage, a flapping check, or a',
    'slow degradation. Quote the error codes rather than paraphrasing them.',
    'If the incidents line up with the check frequency or the timeout in the',
    "monitor's own configuration, say so - that points at the check rather",
    'than at the service.',
  ], { monitor })
);

server.registerPrompt(
  'expiry_audit',
  {
    title: 'Certificate and domain expiry',
    description: PROMPT_DESCRIPTIONS.expiry_audit,
  },
  () => expand('expiry_audit', [
    'Audit what is about to expire in my UptyBots account.',
    '',
    'Call list_monitors twice, once with type "SSL" and once with type',
    '"DOMAIN", then get_monitor on each result to read the expiry date it',
    'reports.',
    '',
    'Sort by days remaining, soonest first, and mark anything under 30 days.',
    'Note separately any monitor of those two types that is paused or has',
    'never completed a check, because it is reporting nothing at all rather',
    'than reporting that it is fine.',
  ])
);

server.registerPrompt(
  'setup_monitor',
  {
    title: 'Set up a new monitor',
    description: PROMPT_DESCRIPTIONS.setup_monitor,
    argsSchema: {
      target: z.string().describe('What to watch: a URL, hostname, host:port, or a scheduled job.'),
    },
  },
  ({ target }) => expand('setup_monitor', [
    'Set up UptyBots monitoring for {{target}}.',
    '',
    'Work out which type fits before creating anything. A web page or an',
    'endpoint that must return a particular status is create_http_monitor;',
    'a JSON API that has to be asked with GET is create_api_monitor; a host',
    'that only needs to answer at all is create_ping_monitor; a game or',
    'database server on a specific port is create_port_monitor; a',
    'certificate is create_ssl_monitor and a domain registration is',
    'create_domain_monitor; a cron job, backup or worker that has to',
    'run on time is create_heartbeat_monitor, whose answer carries the',
    'address the job must call after each run.',
    '',
    'Check list_monitors first so you do not create a duplicate. Tell me',
    'which type you chose and why before you call the create tool, and',
    'leave the check frequency at the default unless I asked for something',
    'specific.',
  ], { target })
);

// ─── START ────────────────────────────────────────────────────────

const transport = new StdioServerTransport();
await server.connect(transport);
