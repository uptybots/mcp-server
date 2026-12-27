// The tools about monitors and their history.
//
// Same rules and messages as App\Service\Mcp\ToolExecutor on the hosted server.

import { apiRequest, collection, getUserIri } from './api.js';
import { restore } from './secrets.js';
import { pick, settingsBody, settingsCopy } from './settings.js';

// Fields of the monitor itself that the tools write under the same name.
const COMMON = ['frequency', 'requestTimeout', 'notificationChannels', 'notifyAfterAttempts'];

// Status widgets of the site: number, what it shows, content type, width, height.
const BADGES = [
  [20, 'history of the period as bars', 'text/html', 160, 14],
  [21, 'history of the period as wide bars', 'text/html', 400, 14],
  [11, 'rounded badge: Operational, Outage, Degraded, Maintenance, Checking', 'image/svg+xml', 80, 24],
  [9, 'badge: UP, DOWN, Issues, Maintenance, Checking', 'image/svg+xml', 80, 24],
  [10, 'badge: Operational, Outage, Degraded, Maintenance, Checking', 'image/svg+xml', 80, 24],
  [4, 'UP, DOWN, Issues, Maintenance, Checking', 'text/html', 80, 20],
  [5, 'Operational, Outage, Degraded, Maintenance, Checking', 'text/html', 80, 20],
  [6, 'coloured circle', 'text/html', 80, 20],
  [7, 'coloured circle with Operational, Outage, Degraded, Maintenance, Checking', 'text/html', 80, 20],
  [8, 'uptime in percent', 'text/html', 50, 20],
  [1, 'UP, DOWN, Issues, Maintenance, Checking', 'text/plain', 80, 30],
  [2, 'Operational, Outage, Degraded, Maintenance, Checking', 'text/plain', 80, 30],
  [3, 'uptime in percent', 'text/plain', 80, 30],
];

const SITE = process.env.UPTYBOTS_API_URL || 'https://uptybots.com';

// Every tool answers the same way about a monitor that was deleted or never there.
async function forMonitor(id, request) {
  try {
    return await request();
  } catch (e) {
    if (e.status === 404) throw new Error(`Monitor ${id} was not found on this account. list_monitors shows the ids.`);
    throw e;
  }
}

// Rows that belong to one monitor. An empty list means "nothing happened" or "no such
// monitor", and the API does not tell them apart, so the monitor is looked up.
async function monitorRows(path, monitorId, params) {
  const rows = await collection(path, { 'target.id': monitorId, ...params });
  if (rows.items.length === 0) await getMonitor(monitorId);
  return rows;
}

// Address of the API for this type: each type has its own, except the two that share the url rules.
const endpoint = (type) => `/api/targets${['HTTP', 'API'].includes(type) ? '' : `/type_${type.toLowerCase()}`}`;

// 30 per page is what the list_monitors description promises; the API's own
// default is 10, so it is asked for explicitly, same as the hosted server does.
export const listMonitors = ({ type, status, search, page }) =>
  collection('/api/targets', { type, statusSummary: status, search, page, 'order[id]': 'desc', itemsPerPage: 30 });

export const getMonitor = (id) => forMonitor(id, () => apiRequest('GET', `/api/targets/${id}`));

async function post(type, name, url, isActive, settings) {
  const created = await apiRequest('POST', endpoint(type), {
    name, url, type, user: await getUserIri(), isActive, ...settings,
  });
  if (created?.id) return created;

  // POST can come back with an empty body: the newest monitor is the one just created.
  const { items } = await collection('/api/targets', { 'order[id]': 'desc', itemsPerPage: 1 });
  return items[0] || { success: true, message: 'Monitor created' };
}

export async function createMonitor(type, args) {
  let { settings } = args;
  const { url } = restore({ url: args.url }, {});

  // A PORT monitor needs its own settings row, the checkers skip one that has none.
  if (type === 'PORT') settings = { portProtocol: args.protocol ?? 'TCP', ...settings };

  const body = pick(args, COMMON);
  if (settings) Object.assign(body, settingsBody(type, settings, { url }));

  return post(type, args.name, url, args.isActive ?? true, body);
}

export async function duplicateMonitor({ id, name, url, isActive }) {
  const source = await getMonitor(id);
  const address = url === undefined ? source.url : restore({ url }, source).url;
  return post(source.type, name ?? source.name, address, isActive ?? true, { ...pick(source, COMMON), ...settingsCopy(source) });
}

export async function updateMonitor({ id, settings = {}, ...args }) {
  let body = pick(args, ['name', 'url', ...COMMON]);
  const hasSettings = Object.keys(settings).length > 0;
  if (Object.keys(body).length === 0 && !hasSettings) {
    throw new Error(`Nothing to change: pass at least one of name, url, ${COMMON.join(', ')}, settings.`);
  }

  const monitor = await getMonitor(id);
  const { type } = monitor;
  body = restore(body, monitor);

  // The API ignores a field the type does not have, and the caller would be told it worked.
  for (const [name, reason] of [['frequency', 'they keep their own schedule'], ['notifyAfterAttempts', 'they alert by the result of one check']]) {
    if (name in body && ['SSL', 'DOMAIN'].includes(type)) {
      throw new Error(`${name} cannot be set on SSL and DOMAIN monitors, ${reason}. Nothing was changed.`);
    }
  }
  if ('requestTimeout' in body && !['HTTP', 'API'].includes(type)) {
    throw new Error(`requestTimeout applies to HTTP and API monitors only, this one is ${type}. Nothing was changed.`);
  }

  if (hasSettings) Object.assign(body, settingsBody(type, settings, { ...monitor, url: body.url ?? monitor.url }));

  await apiRequest('PATCH', `${endpoint(type)}/${id}`, body);
  return getMonitor(id);
}

export async function toggleMonitor(id, isActive) {
  let result = await forMonitor(id, () => apiRequest('PATCH', `/api/targets/${id}/is_active`, { isActive }));
  if (!result?.id) result = await getMonitor(id);

  // Without a balance the API puts the monitor back to paused and still answers 200.
  if (isActive && result.isActive === false) {
    throw new Error('The monitor could not be resumed: the account has no balance. Add funds, then try again.');
  }
  return result;
}

export async function deleteMonitor(id) {
  await forMonitor(id, () => apiRequest('DELETE', `/api/targets/${id}`));
  return { success: true, message: `Monitor ${id} deleted` };
}

export async function resetStatistics(id) {
  await getMonitor(id); // the reset answers the same about a monitor that is not there
  await apiRequest('GET', `/api/target/reset-stats/${id}`);
  return getMonitor(id);
}

export async function getBadges(id) {
  const { publicId } = await getMonitor(id);
  return {
    badges: BADGES.map(([number, shows, contentType, width, height]) => {
      const url = `${SITE}/status/${number}/${publicId}`;
      return {
        shows,
        url,
        contentType,
        html: `<iframe src="${url}" style="border:none;overflow:hidden;min-width:${width}px;height:${height}px" loading="lazy" frameborder="0" allowfullscreen></iframe>`,
      };
    }),
  };
}

export const getIncidents = ({ monitorId, page }) => monitorRows('/api/target_incidents', monitorId, { page });

// The API's date filter reads a bare date as midnight, so without the time "last
// day to include" lost that whole day, and it ignores a date it cannot parse.
function day(value, name, endOfDay = false) {
  if (value === undefined || value === '') return undefined;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error(`${name} must be a date as YYYY-MM-DD.`);
  }
  return endOfDay ? `${value}T23:59:59` : value;
}

// The API answers a reversed range with an empty list, which reads as "nothing was recorded".
export function getStatistics(path, { monitorId, dateFrom, dateTo, page }) {
  const from = day(dateFrom, 'dateFrom');
  const to = day(dateTo, 'dateTo', true);
  if (from && to && from > to) throw new Error('dateFrom must not be later than dateTo.');
  return monitorRows(path, monitorId, { 'date[after]': from, 'date[before]': to, page });
}

export const getNotifications = (args) =>
  collection('/api/user_notifications', pick(args, ['channel', 'search', 'isRead', 'status', 'deliveryStatus', 'page']));
