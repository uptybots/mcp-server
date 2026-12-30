// The settings of a monitor beyond its name, address and interval: the "settings" argument of the
// create and update tools. Names and values are the ones the API uses and get_monitor returns.
//
// Same rules and messages as App\Service\Mcp\MonitorSettings on the hosted server; the schemas come
// from there too, in tools.json.

import { isIP } from 'node:net';

import { restore } from './secrets.js';
import { getTool } from './tools.js';

const IP = ['isAllowIp4', 'isAllowIp6'];
const REQUEST = ['requestMethod', 'requestBody', 'requestContentType', 'responseAccept', 'customHeaders', 'authUsername', 'authPassword'];
const TEXT = ['textContains', 'textNotContains'];
const CERTIFICATE = ['isCheckSsl', 'isBasicSslCheck', 'isNotifySslExpire', 'sslWarnDays'];
const DOMAIN = ['isCheckDomainExpire', 'isNotifyDomainExpire', 'domainWarnDays'];

// The certificate and domain checks inside an HTTP or API monitor: place => the switch, the alert, the days of warning.
const EXPIRY = {
  sslInfo: ['isCheckSsl', 'isNotifySslExpire', 'sslWarnDays'],
  domainInfo: ['isCheckDomainExpire', 'isNotifyDomainExpire', 'domainWarnDays'],
};

// Settings the API keeps under another name: both parts call theirs warnDays.
const API_NAMES = { sslWarnDays: 'warnDays', domainWarnDays: 'warnDays' };

// Where the API keeps each setting of a type; "" is the monitor itself.
const PLACES = {
  HTTP: {
    httpInfo: ['httpAllowedSuccessCodes', 'maxRedirects', ...REQUEST, ...TEXT, ...IP],
    sslInfo: CERTIFICATE,
    domainInfo: DOMAIN,
  },
  API: {
    '': ['checkMode'],
    apiInfo: ['apiAllowedSuccessCodes', ...REQUEST, 'authToken', ...TEXT, ...IP],
    sslInfo: CERTIFICATE,
    domainInfo: DOMAIN,
  },
  PING: { pingInfo: ['pingProtocol', ...IP] },
  PORT: { portInfo: ['portProtocol', ...IP] },
  SSL: { sslInfo: ['isBasicSslCheck', 'sslWarnDays'] },
  DOMAIN: { domainInfo: ['domainWarnDays'] },
  HEARTBEAT: { heartbeatInfo: ['period', 'grace'] },
};

// What a new monitor gets for the settings that were not passed. The certificate and domain checks stay off.
const DEFAULTS = {
  httpInfo: {
    httpAllowedSuccessCodes: [200], maxRedirects: 3, requestMethod: 'HEAD', requestContentType: 'text/html',
    responseAccept: 'text/html', isAllowIp4: true, isAllowIp6: true,
  },
  apiInfo: {
    apiAllowedSuccessCodes: [200], requestMethod: 'GET', requestContentType: 'application/json',
    responseAccept: 'application/json', isAllowIp4: true, isAllowIp6: true,
  },
  pingInfo: { pingProtocol: 'ICMP', isAllowIp4: true, isAllowIp6: true },
  portInfo: { portProtocol: 'TCP', isAllowIp4: true, isAllowIp6: true },
  sslInfo: { isCheckSsl: false, isBasicSslCheck: true, isNotifySslExpire: true },
  domainInfo: { isCheckDomainExpire: false, isNotifyDomainExpire: true },
  heartbeatInfo: {},
};

export const pick = (object, names) =>
  Object.fromEntries(names.filter((name) => object?.[name] !== undefined).map((name) => [name, object[name]]));

// What the monitor has now for these settings, under the names of the settings.
const storedOf = (info, names) =>
  Object.fromEntries(names.filter((name) => info?.[API_NAMES[name] ?? name] !== undefined).map((name) => [name, info[API_NAMES[name] ?? name]]));

const apiNames = (settings) =>
  Object.fromEntries(Object.entries(settings).map(([name, value]) => [API_NAMES[name] ?? name, value]));

// The part of the API request that carries the settings. The whole object goes out, with what is
// stored now under what was passed: a part of it would leave a new row without the values the bots need.
export function settingsBody(type, settings, monitor) {
  const given = empties(settings);
  assertType(type, given);
  const body = {};

  for (const [place, names] of Object.entries(PLACES[type])) {
    const mine = pick(given, names);
    if (Object.keys(mine).length === 0) continue;

    if (place === '') {
      Object.assign(body, mine);
      continue;
    }

    const stored = storedOf(monitor[place], names);
    const [check, notify] = EXPIRY[place] ?? [];

    // The site form saves "no alert" along with a certificate or domain check that is off. Switching the
    // check on must not inherit it, or the expiry would pass in silence.
    if (check && names.includes(check) && mine[check] && !stored[check]) {
      delete stored[notify];
    }

    body[place] = { ...DEFAULTS[place], ...stored, ...restore(mine, stored) };
  }

  if (type === 'SSL') delete body.sslInfo?.isCheckSsl; // an SSL monitor is this check, there is nothing to switch

  // A DOMAIN monitor is this check with its alert, as its site form saves it
  if (type === 'DOMAIN' && body.domainInfo) Object.assign(body.domainInfo, { isCheckDomainExpire: true, isNotifyDomainExpire: true });

  if (type === 'API') setMode(body, given, monitor);

  assertUseful(type, body, given, monitor);
  return Object.fromEntries(Object.entries(body).map(([place, part]) => [place, part !== null && typeof part === 'object' ? apiNames(part) : part]));
}

// Everything needed to create the same monitor again.
export function settingsCopy(monitor) {
  const body = {};
  for (const [place, names] of Object.entries(PLACES[monitor.type])) {
    if (place === '') Object.assign(body, pick(monitor, names));
    // An SSL or DOMAIN monitor offers fewer settings than it has
    else if (monitor[place]) {
      const all = { sslInfo: CERTIFICATE, domainInfo: DOMAIN }[place] ?? [...names, 'requestSequence'];
      body[place] = apiNames(storedOf(monitor[place], all));
    }
  }
  return body;
}

function assertType(type, given) {
  const names = Object.values(PLACES[type]).flat();
  const unknown = Object.keys(given).find((name) => !names.includes(name));
  if (unknown) {
    throw new Error(`settings.${unknown} does not apply to ${type} monitors${names.length === 0 ? ', they have no settings' : `. Theirs: ${names.join(', ')}`}. Nothing was changed.`);
  }

  // The schema of update_monitor holds the values of all types together
  const own = getTool(`create_${type.toLowerCase()}_monitor`).inputSchema.properties.settings?.properties ?? {};
  for (const [name, value] of Object.entries(given)) {
    const allowed = own[name]?.enum;
    if (allowed && !allowed.includes(value)) {
      throw new Error(`settings.${name} must be one of: ${allowed.join(', ')} in ${type} monitors. Nothing was changed.`);
    }
  }
}

// An empty text or list clears the setting, as an emptied field of the site form does.
export function empties(given) {
  const result = { ...given };
  for (const name of ['requestBody', 'customHeaders', 'authUsername', 'authPassword', 'authToken', ...TEXT]) {
    if (result[name] === '' || (Array.isArray(result[name]) && result[name].length === 0)) result[name] = null;
  }
  return result;
}

// A synthetic check runs a request sequence instead of one method. There is one sequence so far, so it is not asked for.
function setMode(body, given, monitor) {
  const synthetic = (given.checkMode ?? monitor.checkMode ?? 'SIMPLE') === 'SYNTHETIC';

  if (synthetic && given.requestMethod) {
    throw new Error('settings.requestMethod does not apply to a synthetic monitor, it sends POST, GET and DELETE. Set checkMode to SIMPLE to use one method. Nothing was changed.');
  }
  for (const name of TEXT) {
    if (synthetic && given[name] != null) throw new Error(`settings.${name} works in SIMPLE mode only. Nothing was changed.`);
  }
  if (!given.checkMode && !body.apiInfo) return;

  body.apiInfo ??= { ...DEFAULTS.apiInfo, ...pick(monitor.apiInfo, PLACES.API.apiInfo) };
  body.apiInfo.requestSequence = synthetic ? 'POST_GET_DELETE' : null;
  body.apiInfo.requestMethod = synthetic ? null : body.apiInfo.requestMethod ?? 'GET';
  if (synthetic) for (const name of TEXT) body.apiInfo[name] = null;

  if (synthetic && (body.apiInfo.requestBody ?? '') === '') {
    throw new Error('settings.requestBody is required in SYNTHETIC mode: it is the record to create. Nothing was changed.');
  }
}

// Settings the API would store and no check would ever use. The caller would be told it worked.
function assertUseful(type, body, given, monitor) {
  const method = (body.httpInfo ?? body.apiInfo)?.requestMethod;
  const withBody = type === 'HTTP' ? ['POST'] : ['POST', 'PUT', 'PATCH'];
  if (given.requestBody && method && !withBody.includes(method)) {
    throw new Error(`settings.requestBody is not sent with ${method}. Set requestMethod to POST as well. Nothing was changed.`);
  }
  for (const name of TEXT) {
    if (given[name] != null && ['HEAD', 'OPTIONS'].includes(method)) {
      throw new Error(`settings.${name} needs an answer with content, and ${method} has none. Set requestMethod to GET as well. Nothing was changed.`);
    }
  }

  if (type !== 'HTTP' && type !== 'API') return;

  for (const [place, [check, notify, days]] of Object.entries(EXPIRY)) {
    const isOn = body[place]?.[check] ?? false;

    if (given[notify] === true && !isOn) {
      throw new Error(`settings.${notify} needs ${check} to be on. Nothing was changed.`);
    }
    if (given[days] !== undefined && !(isOn && body[place]?.[notify])) {
      throw new Error(`settings.${days} needs ${isOn ? notify : check} to be on. Nothing was changed.`);
    }
    if (isOn && given[check] === true && isAddress(monitor.url)) {
      throw new Error(`settings.${check} needs a domain name, and the address of this monitor is an IP. Nothing was changed.`);
    }
  }
}

function isAddress(url) {
  try {
    return isIP(new URL(url).hostname.replace(/^\[|\]$/g, '')) !== 0;
  } catch {
    return false;
  }
}
