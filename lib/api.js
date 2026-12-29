const BASE_URL = process.env.UPTYBOTS_API_URL || 'https://uptybots.com';
const API_KEY = process.env.UPTYBOTS_API_KEY || '';

let _userIri = null;

export async function getUserIri() {
  if (_userIri) return _userIri;
  const data = await apiRequest('GET', '/api/me');
  _userIri = data['@id'];
  return _userIri;
}

// The API names its own fields, the caller knows only the arguments of the tool.
const argumentNames = (message) => message
  .replace(/\b(http|api|ping|port|ssl|domain|heartbeat)Info\./g, 'settings.')
  .replace(/\bwebhookInfo\./g, '')
  .replace(/\bnotificationEmail:/g, 'emailAddress:')
  .replace(/(customHeaders\[\d+\])\[(name|value)\]/g, '$1.$2');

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
      detail = json['hydra:description'] || json.detail || json.message || (typeof json.error === 'string' && json.error) || text;
    } catch {}
    throw Object.assign(new Error(`API error ${res.status}: ${argumentNames(String(detail))}`), { status: res.status });
  }

  if (res.status === 204) return null;
  return res.json();
}

export async function collection(path, params = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') query.set(key, String(value));
  }
  const qs = query.toString();
  const data = await apiRequest('GET', path + (qs ? `?${qs}` : ''));

  return {
    items: data['hydra:member'] || data['member'] || [],
    totalItems: data['hydra:totalItems'] ?? data['totalItems'] ?? null,
  };
}
