# UptyBots MCP Server

Connect AI assistants like **Claude**, **Cursor**, and other MCP-compatible tools to your [UptyBots](https://uptybots.com) uptime monitors.

## What is this?

An [MCP (Model Context Protocol)](https://modelcontextprotocol.io) server that gives AI assistants access to your UptyBots monitoring data. Ask your AI to check monitor status, review incidents, create new monitors, and more - through natural conversation.

## You probably want the hosted server instead

There is now a remote server that needs no install and no API key:

```
https://mcp.uptybots.com/mcp
```

Add that URL to your client and it opens a browser for you to sign in and approve
access. If you do not have an UptyBots account yet, you can create one at that step.

With Claude Code:

```bash
claude mcp add --transport http uptybots https://mcp.uptybots.com/mcp
```

then run `/mcp`, pick **uptybots** and authenticate.

**This package is the local alternative.** It runs on your own machine and
authenticates with an API key instead of a browser sign-in - the right choice for
MCP clients that cannot talk to remote servers, and for offline or self-contained
setups. It exposes the same 36 tools and is not going away.

## Prerequisites

- [Node.js](https://nodejs.org/) 18 or later
- A [UptyBots](https://uptybots.com) account
- An API key from [Account → API Keys](https://uptybots.com/account/api-keys)

## Setup

### 1. Configure your AI client

No install step needed: `npx` fetches the published package on first run.

Add to your MCP client configuration:

**Claude Desktop** (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "uptybots": {
      "command": "npx",
      "args": ["-y", "uptybots-mcp-server"],
      "env": {
        "UPTYBOTS_API_URL": "https://uptybots.com",
        "UPTYBOTS_API_KEY": "upty_your_api_key_here"
      }
    }
  }
}
```

**Claude Code** (`~/.claude/settings.json`) and **Cursor** (`.cursor/mcp.json`) use the same format.

### 2. Restart your AI client

The MCP tools will be available immediately.

### Running from source (optional)

To run a local checkout instead of the npm package:

```bash
git clone https://github.com/uptybots/mcp-server.git
cd mcp-server
npm install
```

Then point the client at the checkout:

```json
{
  "mcpServers": {
    "uptybots": {
      "command": "node",
      "args": ["/path/to/mcp-server/index.js"],
      "env": {
        "UPTYBOTS_API_URL": "https://uptybots.com",
        "UPTYBOTS_API_KEY": "upty_your_api_key_here"
      }
    }
  }
}
```

## Available Tools (36)

### Read
| Tool | Description |
|------|-------------|
| `list_monitors` | List all monitors with filters (type, status, tag, text in the name or address) |
| `get_monitor` | Get monitor details by ID |
| `list_tags` | List the tags of the account with the number of monitors on each |
| `get_incidents` | Get downtime incidents for a monitor |
| `get_stats_hourly` | Uptime and response times in steps of about 45 minutes, kept for 45 days |
| `get_stats_daily` | Uptime and response times in steps of 24 hours, kept for 400 days |
| `get_notifications` | Notification history |
| `get_status_badge` | Badges and widgets with the live state of a monitor |
| `list_status_pages` | List the public status pages of the account with their addresses |

### Create
| Tool | Description |
|------|-------------|
| `create_http_monitor` | Create HTTP/HTTPS monitor |
| `create_api_monitor` | Create API endpoint monitor |
| `create_ping_monitor` | Create ICMP ping monitor |
| `create_port_monitor` | Create TCP or UDP port monitor |
| `create_ssl_monitor` | Create SSL certificate monitor |
| `create_domain_monitor` | Create domain expiration monitor |
| `create_heartbeat_monitor` | Create a heartbeat monitor for a cron job, backup or worker |
| `duplicate_monitor` | Copy a monitor with all its settings |

### Manage
| Tool | Description |
|------|-------------|
| `update_monitor` | Change the name, address, frequency, alert channels, tags, maintenance windows or any other setting; history stays |
| `bulk_update_monitors` | Change many monitors at once: tags, frequency, alert channels, maintenance windows |
| `pause_monitor` | Pause a monitor |
| `resume_monitor` | Resume a paused monitor |
| `reset_monitor_statistics` | Erase the history and start counting from zero |
| `delete_monitor` | Delete a monitor |
| `create_status_page` | Create a public status page for the monitors with one tag |
| `update_status_page` | Change the title or the tag of a status page, switch it off and on |
| `delete_status_page` | Delete a status page |

The create tools and `update_monitor` take the same settings as the forms in the dashboard: request
method, expected status codes, body, headers, authentication, redirects, IPv4 and IPv6, certificate
and domain checks, alert channels and the number of failed checks before an alert.

### Notifications
| Tool | Description |
|------|-------------|
| `get_notification_settings` | Show which channels are on, the email address, Telegram, the webhook and the uptime reports |
| `update_notification_settings` | Switch channels and uptime reports on or off, change the email address, disconnect Telegram |
| `connect_telegram` | Get a personal link that connects a Telegram chat |
| `update_webhook` | Set up or change the webhook: a custom request or a ready message to Discord or Slack, and the kinds of events |
| `delete_webhook` | Delete the webhook |
| `send_test_notification` | Send a test message by email, Telegram or webhook |
| `get_webhook_deliveries` | What was sent to the webhook and what it answered |
| `resend_webhook` | Send an earlier webhook call again |
| `mark_notifications_read` | Mark alerts as read or unread |
| `delete_notifications` | Delete alerts from the history |

Passwords, tokens and header values stored in monitors and the webhook are never shown to the
assistant: it sees `[redacted]` in their place. No tool can reach the account password, login email,
billing or API keys.

## Prompts (5)

Starting sentences an assistant can offer instead of asking you to phrase the request
yourself. Each one is a wording of something the tools above already do; none adds
capability. The hosted server offers exactly the same five.

| Prompt | Argument | What it asks for |
|--------|----------|------------------|
| `status_check` | none | What is failing right now, and since when |
| `uptime_report` | `days` (optional, default 7) | Uptime and response times over a period, worst first |
| `incident_review` | `monitor` | The failure pattern of one monitor: outage, flapping, or degradation |
| `expiry_audit` | none | SSL certificates and domains by how soon they expire |
| `setup_monitor` | `target` | The right monitor type for a target, then create it |

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `UPTYBOTS_API_URL` | No | API base URL (default: `https://uptybots.com`) |
| `UPTYBOTS_API_KEY` | Yes | Your API key (starts with `upty_`) |

## Documentation

- [MCP Server Docs](https://uptybots.com/docs/mcp) - full setup guide and tool reference, covering both the hosted server and this one
- [REST API Reference](https://uptybots.com/docs/api) - the API that powers the MCP server
- [Account → Connected Applications](https://uptybots.com/account/connected-apps) - review and revoke access granted through the hosted server

## License

MIT
