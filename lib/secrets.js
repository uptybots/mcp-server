// Keeps passwords, tokens and header values out of the assistant.
//
// The REST API returns them to the owner, which is right for the owner's own dashboard. Here the
// same JSON lands in a third party's model context and logs, so every answer shows MASK in their
// place. MASK sent back in an update means "keep the stored value", otherwise an assistant could
// not add one header without asking for all the others.
//
// Same rules as App\Service\Mcp\Secrets on the hosted server.

export const MASK = '[redacted]';

const FIELDS = ['authPassword', 'authToken'];

// The password of https://user:password@host, wherever an address stands.
const URL_PASSWORD = /(:\/\/[^/\s:@"]*:)([^/\s@"]+)(?=@)/g;

// The token that ends the address of a Discord or Slack incoming webhook: whoever has it can write to the channel.
const CHAT_TOKEN = /(https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/|https:\/\/hooks\.slack\.com\/services\/(?:[\w-]+\/)*)([\w-]+)/g;

// Names inside a request body whose value is hidden.
const BODY_NAMES = /passw|pwd|secret|token|(api|access|private)[_-]?key|auth|credential|session|cookie|signature/i;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isEmpty = (value) => value === undefined || value === null || value === '';

const nothingStored = (name) =>
  new Error(`${name}: "${MASK}" keeps the stored value, and there is none. Pass the real one. Nothing was changed.`);

function parse(text) {
  try { return JSON.parse(text); } catch { return undefined; }
}

export function redact(data) {
  if (typeof data === 'string') return data.replace(URL_PASSWORD, `$1${MASK}`).replace(CHAT_TOKEN, `$1${MASK}`);
  if (Array.isArray(data)) return data.map(redact);
  if (!isObject(data)) return data;

  return Object.fromEntries(Object.entries(data).map(([key, value]) => {
    if (FIELDS.includes(key)) return [key, typeof value === 'string' && value !== '' ? MASK : null];
    if (key === 'customHeaders' && Array.isArray(value)) return [key, value.map((h) => ({ name: h?.name ?? null, value: MASK }))];
    if (key === 'requestBody' && typeof value === 'string') return [key, redact(redactBody(value))];
    return [key, redact(value)];
  }));
}

// Puts the stored values back where the caller sent MASK.
export function restore(given, stored) {
  const result = { ...given };

  for (const name of FIELDS) {
    if (result[name] === MASK) {
      if (isEmpty(stored[name])) throw nothingStored(name);
      result[name] = stored[name];
    }
  }

  if (typeof result.url === 'string' && result.url.includes(`:${MASK}@`)) {
    const [password] = [...String(stored.url ?? '').matchAll(URL_PASSWORD)].map((found) => found[2]);
    if (!password) throw nothingStored('url');
    result.url = result.url.replace(`:${MASK}@`, () => `:${password}@`);
  }

  // The address of a chat webhook sent back as it was shown
  if (typeof result.url === 'string' && result.url.endsWith(`/${MASK}`)) {
    const url = String(stored.url ?? '');
    if (redact(url) !== result.url) throw nothingStored('url');
    result.url = url;
  }

  if (Array.isArray(result.customHeaders)) {
    const values = new Map((stored.customHeaders ?? []).map((h) => [String(h.name ?? '').toLowerCase(), h.value]));
    result.customHeaders = result.customHeaders.map((header) => {
      if (header.value !== MASK) return header;
      const value = values.get(header.name.toLowerCase());
      if (isEmpty(value)) throw nothingStored(`header ${header.name}`);
      return { ...header, value };
    });
  }

  if (typeof result.requestBody === 'string' && result.requestBody.includes(MASK)) {
    const body = parse(result.requestBody);
    if (body !== undefined) result.requestBody = JSON.stringify(restoreBody(body, parse(stored.requestBody ?? '')));
  }

  return result;
}

function redactBody(body) {
  if (body === '') return body;

  const data = parse(body);
  if (data === null || typeof data !== 'object') return MASK;

  // Untouched when there is nothing to hide, so the user's own formatting survives.
  const state = { found: false };
  const masked = maskNames(data, state);
  return state.found ? JSON.stringify(masked) : body;
}

function maskNames(data, state) {
  if (Array.isArray(data)) return data.map((item) => maskNames(item, state));
  if (!isObject(data)) return data;

  return Object.fromEntries(Object.entries(data).map(([name, value]) => {
    if (value !== null && value !== '' && BODY_NAMES.test(name)) {
      state.found = true;
      return [name, MASK];
    }
    return [name, maskNames(value, state)];
  }));
}

function restoreBody(given, stored, path = 'requestBody') {
  if (given === MASK) {
    if (stored === undefined || stored === null) throw nothingStored(path);
    return stored;
  }
  if (Array.isArray(given)) {
    return given.map((item, i) => restoreBody(item, Array.isArray(stored) ? stored[i] : undefined, `${path}.${i}`));
  }
  if (isObject(given)) {
    return Object.fromEntries(Object.entries(given).map(([name, value]) =>
      [name, restoreBody(value, isObject(stored) ? stored[name] : undefined, `${path}.${name}`)]));
  }
  return given;
}
