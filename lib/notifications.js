// The tools about how the account is notified: channels, address, Telegram, webhook, and the alerts
// themselves. Password, login email, billing and API keys are deliberately not here.
//
// Same rules and messages as App\Service\Mcp\NotificationTools on the hosted server.

import { apiRequest, collection, getUserIri } from './api.js';
import { restore } from './secrets.js';
import { empties, pick } from './settings.js';

// Argument => field of the API, all of them switches saved by one request.
const SWITCHES = {
  emailEnabled: 'isAllowNotificationEmail',
  telegramEnabled: 'isAllowNotificationTelegram',
  webhookEnabled: 'isAllowNotificationWebhook',
  weeklyReport: 'isAllowUptimeReportWeek',
  monthlyReport: 'isAllowUptimeReportMonth',
  yearlyReport: 'isAllowUptimeReportYear',
};

const WEBHOOK_FIELDS = ['format', 'url', 'requestMethod', 'requestBody', 'customHeaders', 'authUsername', 'authPassword', 'isOnOk', 'isOnWarning', 'isOnError'];

// What only a webhook of the CUSTOM format sends: for a chat the message is written by the service.
const WEBHOOK_REQUEST = ['requestMethod', 'requestBody', 'customHeaders', 'authUsername', 'authPassword'];

// As in the site form.
const WEBHOOK_DEFAULTS = { format: 'CUSTOM', requestMethod: 'GET', isOnOk: false, isOnWarning: true, isOnError: true };

const user = async (path = '') => (await getUserIri()) + path;

async function getWebhook() {
  const { webhookInfo } = await apiRequest('GET', await user('/webhook'));
  return webhookInfo ? pick(webhookInfo, WEBHOOK_FIELDS) : null;
}

export async function getSettings() {
  const data = await apiRequest('GET', await user());
  const settings = {
    emailAddress: data.notificationEmail ?? null,
    emailConfirmed: data.emailVerified ?? data.isEmailVerified ?? false,
    telegramConnected: (data.telegramChatId ?? '') !== '',
  };
  for (const [name, field] of Object.entries(SWITCHES)) settings[name] = data[field] ?? false;
  settings.webhook = await getWebhook();
  return settings;
}

export async function updateSettings(args) {
  if (Object.keys(args).length === 0) {
    throw new Error('Nothing to change: pass at least one of emailEnabled, emailAddress, telegramEnabled, telegramConnected, webhookEnabled, weeklyReport, monthlyReport, yearlyReport.');
  }
  if (args.telegramConnected === true) {
    throw new Error('telegramConnected can only be set to false, which disconnects the chat. connect_telegram gives the link that connects one. Nothing was changed.');
  }

  // First, because it is the only one that can be refused
  if (args.emailAddress !== undefined) {
    await apiRequest('PATCH', await user('/notification-email'), { notificationEmail: args.emailAddress });
  }
  if (args.telegramConnected !== undefined) {
    await apiRequest('PATCH', await user('/notification-telegram'), { telegramChatId: null });
  }

  const switches = Object.fromEntries(Object.entries(SWITCHES)
    .filter(([name]) => args[name] !== undefined).map(([name, field]) => [field, args[name]]));
  if (Object.keys(switches).length > 0) {
    await apiRequest('PATCH', await user('/notification-channel-allow'), switches);
  }

  return getSettings();
}

export async function connectTelegram() {
  const { url } = await apiRequest('POST', '/api/telegram/connect');
  return { url };
}

export async function updateWebhook(args) {
  if (Object.keys(args).length === 0) throw new Error(`Nothing to change: pass at least one of ${WEBHOOK_FIELDS.join(', ')}.`);

  const stored = await getWebhook();
  if (!stored && args.url === undefined) throw new Error('There is no webhook yet, so url is required.');

  const given = empties(args);
  const webhook = { ...WEBHOOK_DEFAULTS, ...stored, ...restore(given, stored ?? {}) };
  if (webhook.format !== 'CUSTOM') {
    const unused = WEBHOOK_REQUEST.find((name) => given[name] !== undefined && given[name] !== null);
    if (unused) throw new Error(`${unused} is not used with format ${webhook.format}, where the message is written by the service. Nothing was changed.`);
  }
  if (args.requestBody && webhook.requestMethod !== 'POST') {
    throw new Error('requestBody is sent only with POST. Set requestMethod to POST as well. Nothing was changed.');
  }

  await apiRequest('PATCH', await user('/webhook'), { webhookInfo: webhook });
  return getSettings();
}

export async function deleteWebhook() {
  if (!(await getWebhook())) throw new Error('There is no webhook to delete.');
  await apiRequest('PATCH', await user('/webhook'), { webhookInfo: null });
  return { success: true, message: 'Webhook deleted' };
}

export async function sendTest(channel) {
  const settings = await getSettings();
  let missing;
  if (channel === 'email' && !settings.emailAddress) missing = 'emailAddress is not set';
  else if (channel === 'telegram' && !settings.telegramConnected) missing = 'no Telegram chat is connected, connect_telegram gives the link';
  else if (channel === 'webhook' && !settings.webhook) missing = 'there is no webhook, update_webhook creates one';
  else if (!settings[`${channel}Enabled`]) missing = `${channel}Enabled is off, update_notification_settings switches it on`;
  if (missing) throw new Error(`No test was sent: ${missing}.`);

  const { error } = await apiRequest('GET', `/api/notifications/test/${channel.toUpperCase()}`);
  if (error) throw new Error(`No test was sent: ${error}.`);
  return { success: true, message: `A test was sent to ${channel}. In a few seconds get_notifications with channel "${channel}" shows whether it was delivered.` };
}

export async function getDeliveries(page) {
  return collection('/api/user_webhook_logs', { page, 'order[id]': 'desc', itemsPerPage: 30 });
}

export async function resend(id) {
  let result;
  try {
    result = await apiRequest('POST', `/api/notifications/webhook-resend/${id}`);
  } catch (e) {
    if (e.status === 404) throw new Error(`Webhook delivery ${id} was not found on this account. get_webhook_deliveries shows the ids.`);
    throw e;
  }
  if (!result.isSent) {
    throw new Error('Nothing was sent: the alert or its monitor is gone, or the webhook is deleted or does not take this kind of event.');
  }
  const code = result.code ?? null;
  return {
    success: code >= 200 && code < 300,
    statusCode: code,
    message: code === null ? 'Sent again, no answer from the address' : `Sent again, the answer was HTTP ${code}`,
  };
}

async function each(ids, request, done) {
  const unique = [...new Set(ids)];
  const missing = [];
  for (const id of unique) {
    try {
      await request(id);
    } catch (e) {
      if (e.status !== 404) throw e;
      missing.push(id);
    }
  }
  if (missing.length === unique.length) {
    throw new Error('None of these notifications was found on this account. get_notifications shows the ids.');
  }
  return {
    success: true,
    message: `Notifications ${done}: ${unique.length - missing.length}${missing.length ? `. Not found: ${missing.join(', ')}` : ''}`,
  };
}

export const markRead = (ids, isRead = true) =>
  each(ids, (id) => apiRequest('PATCH', `/api/user_notifications/${id}`, { isRead }), isRead ? 'marked as read' : 'marked as unread');

export const deleteNotifications = (ids) =>
  each(ids, (id) => apiRequest('DELETE', `/api/user_notifications/${id}`), 'deleted');
