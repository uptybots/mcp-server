const BASE_URL = process.env.UPTYBOTS_API_URL || 'https://uptybots.com';
const API_KEY = process.env.UPTYBOTS_API_KEY || '';

let _userIri = null;

export async function getUserIri() {
  if (_userIri) return _userIri;
  const data = await apiRequest('GET', '/api/me');
  _userIri = data['@id'];
  return _userIri;
}

export async function apiRequest(method, path, body = null) {
  const url = `${BASE_URL}${path}`;

  const headers = {
    'X-API-Key': API_KEY,
    'Accept': 'application/ld+json',
  };

  if (body) {
    headers['Content-Type'] = method === 'PATCH'
      ? 'application/merge-patch+json'
      : 'application/ld+json';
  }

  const res = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  if (!res.ok) {
    const text = await res.text();
    let detail = text;
    try {
      const json = JSON.parse(text);
      detail = json['hydra:description'] || json.detail || json.message || text;
    } catch {}
    throw Object.assign(new Error(`API error ${res.status}: ${detail}`), { status: res.status });
  }

  if (res.status === 204) return null;
  return res.json();
}

export function buildQuery(params) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      query.set(key, String(value));
    }
  }
  const qs = query.toString();
  return qs ? `?${qs}` : '';
}

function formatCollection(data) {
  return {
    items: data['hydra:member'] || data['member'] || [],
    totalItems: data['hydra:totalItems'] ?? data['totalItems'] ?? null,
  };
}

// Every tool answers the same way about a monitor that was deleted or never there.
// Same text as ToolExecutor::execute() on the hosted server.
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
async function monitorRows(monitorId, path) {
  const rows = formatCollection(await apiRequest('GET', path));
  if (rows.items.length === 0) await getMonitor(monitorId);
  return rows;
}

// --- Monitors ---

// 30 per page is what the list_monitors description promises; the API's own
// default is 10, so it is asked for explicitly, same as the remote server does.
export async function listMonitors({ type, status, page, itemsPerPage = 30 } = {}) {
  const qs = buildQuery({ type, statusSummary: status, page, 'order[id]': 'desc', itemsPerPage });
  const data = await apiRequest('GET', `/api/targets${qs}`);
  return formatCollection(data);
}

export async function getMonitor(id) {
  return forMonitor(id, () => apiRequest('GET', `/api/targets/${id}`));
}

export async function createMonitor(endpoint, body) {
  const result = await apiRequest('POST', `/api/targets${endpoint}`, body);
  if (result && result.id) return result;
  // POST returns null body — fetch the newest monitor by name
  const qs = buildQuery({ 'order[id]': 'desc', itemsPerPage: 1 });
  const list = await apiRequest('GET', `/api/targets${qs}`);
  const items = list['hydra:member'] || list['member'] || [];
  return items[0] || { success: true, message: 'Monitor created' };
}

// Same rules and messages as ToolExecutor::update() on the hosted server.
export async function updateMonitor(id, fields) {
  const body = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined && value !== null));
  if (Object.keys(body).length === 0) {
    throw new Error('Nothing to change: pass at least one of name, url, frequency, requestTimeout.');
  }

  // The API ignores a field the type does not have, and the caller would be told it worked.
  const { type } = await getMonitor(id);
  if ('frequency' in body && ['SSL', 'DOMAIN'].includes(type)) {
    throw new Error('frequency cannot be set on SSL and DOMAIN monitors, they keep their own schedule. Nothing was changed.');
  }
  if ('requestTimeout' in body && !['HTTP', 'API'].includes(type)) {
    throw new Error(`requestTimeout applies to HTTP and API monitors only, this one is ${type}. Nothing was changed.`);
  }

  const endpoint = ['HTTP', 'API'].includes(type) ? '' : `/type_${type.toLowerCase()}`;
  await apiRequest('PATCH', `/api/targets${endpoint}/${id}`, body);
  return getMonitor(id);
}

export async function toggleMonitor(id, isActive) {
  const result = await forMonitor(id, () => apiRequest('PATCH', `/api/targets/${id}/is_active`, { isActive }));
  if (result && result.id) return result;
  return getMonitor(id);
}

export async function deleteMonitor(id) {
  return forMonitor(id, () => apiRequest('DELETE', `/api/targets/${id}`));
}

// --- Incidents ---

export async function getIncidents({ monitorId, page } = {}) {
  const qs = buildQuery({ 'target.id': monitorId, page });
  return monitorRows(monitorId, `/api/target_incidents${qs}`);
}

// --- Stats ---

// The API's date filter reads a bare date as midnight, so without the time "last
// day to include" lost that whole day, and it ignores a date it cannot parse.
// Same rule as ToolExecutor::day() on the hosted server.
function day(value, name, endOfDay = false) {
  if (value === undefined || value === null || value === '') return undefined;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error(`${name} must be a date as YYYY-MM-DD.`);
  }
  return endOfDay ? `${value}T23:59:59` : value;
}

// The API answers a reversed range with an empty list, which reads as "nothing was recorded".
function period(dateFrom, dateTo) {
  const from = day(dateFrom, 'dateFrom');
  const to = day(dateTo, 'dateTo', true);
  if (from && to && from > to) throw new Error('dateFrom must not be later than dateTo.');
  return { 'date[after]': from, 'date[before]': to };
}

export async function getStatsHourly({ monitorId, dateFrom, dateTo, page } = {}) {
  const qs = buildQuery({
    'target.id': monitorId,
    ...period(dateFrom, dateTo),
    page,
  });
  return monitorRows(monitorId, `/api/target_stats_hourlies${qs}`);
}

export async function getStatsDaily({ monitorId, dateFrom, dateTo, page } = {}) {
  const qs = buildQuery({
    'target.id': monitorId,
    ...period(dateFrom, dateTo),
    page,
  });
  return monitorRows(monitorId, `/api/target_stats_dailies${qs}`);
}

// --- Notifications ---

export async function getNotifications({ channel, status, deliveryStatus, page } = {}) {
  const qs = buildQuery({ channel, status, deliveryStatus, page });
  const data = await apiRequest('GET', `/api/user_notifications${qs}`);
  return formatCollection(data);
}
