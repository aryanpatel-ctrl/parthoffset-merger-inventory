const crypto = require('crypto');
const logger = require('../../utils/logger');

/**
 * WhatsApp Business Platform (Meta Cloud API) for business messages to suppliers.
 *
 * Settings come from .env:
 *   WHATSAPP_PHONE_NUMBER_ID      the sending number's ID (not the phone number)
 *   WHATSAPP_BUSINESS_ACCOUNT_ID  WhatsApp Business Account (WABA) ID, used to manage templates
 *   WHATSAPP_ACCESS_TOKEN         access token (temporary while testing, a system user token when live)
 *   WHATSAPP_APP_SECRET           app secret, checks that delivery updates really come from Meta
 *   WHATSAPP_VERIFY_TOKEN         any secret text, entered in Meta's webhook settings
 *   WHATSAPP_APP_ID               app ID (App settings → Basic); only needed to submit templates with a PDF
 *   WHATSAPP_TEMPLATE_LANGUAGE    template language code (default "en")
 *   WHATSAPP_MONTHLY_LIMIT        most WhatsApp messages per calendar month (default 500; 0 = no limit)
 *   WHATSAPP_API_VERSION          Graph API version (default v23.0)
 *   WHATSAPP_API_BASE             only for tests (default https://graph.facebook.com)
 *
 * Never throws: every call resolves to { success, ... , error? } so one bad number cannot stop a batch.
 */

const REQUEST_TIMEOUT_MS = 20 * 1000;

const settings = () => ({
  phoneNumberId: (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim(),
  businessAccountId: (process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '').trim(),
  token: (process.env.WHATSAPP_ACCESS_TOKEN || '').trim(),
  appSecret: (process.env.WHATSAPP_APP_SECRET || '').trim(),
  verifyToken: (process.env.WHATSAPP_VERIFY_TOKEN || '').trim(),
  appId: (process.env.WHATSAPP_APP_ID || '').trim(),
  language: (process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en').trim(),
  version: (process.env.WHATSAPP_API_VERSION || 'v23.0').trim(),
  base: (process.env.WHATSAPP_API_BASE || 'https://graph.facebook.com').replace(/\/+$/, ''),
});

/**
 * The switch: WHATSAPP_ENABLED=false turns WhatsApp off on this server (no message goes to Meta, the screens grey the
 * WhatsApp buttons out); unset or anything else = on. Email and everything else keep working.
 */
const isWhatsAppEnabled = () => String(process.env.WHATSAPP_ENABLED ?? '').trim().toLowerCase() !== 'false';
// Never "temporary" in this text: the send queue would read that as a passing failure and try again (sendQueue.js)
const WHATSAPP_OFF = 'WhatsApp is turned off on this server for now (WHATSAPP_ENABLED=false). Send by email instead.';

/** True when messages can be sent */
const isWhatsAppConfigured = () => {
  const s = settings();
  return isWhatsAppEnabled() && Boolean(s.phoneNumberId && s.token);
};

/** Why WhatsApp cannot be used right now, or null */
const whatsappBlocker = () => {
  if (!isWhatsAppEnabled()) return WHATSAPP_OFF;
  const s = settings();
  if (!s.phoneNumberId || !s.token) return 'WhatsApp is not set up on the server yet (WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_ACCESS_TOKEN are missing).';
  return null;
};

const monthlyLimit = () => {
  const raw = process.env.WHATSAPP_MONTHLY_LIMIT;
  if (raw === undefined || raw === '') return 500;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 500;
};

/**
 * Phone number in the form WhatsApp expects: country code + number, digits only (e.g. 919825012345).
 * 10-digit Indian mobile numbers get +91; a leading 0 is dropped. Returns '' when it cannot be a number.
 */
const normalizePhone = (value, defaultCountry = '91') => {
  let digits = String(value || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (digits.length === 10) digits = `${defaultCountry}${digits}`;
  return digits.length >= 11 && digits.length <= 15 ? digits : '';
};

/** "+91 98250 12345" for screens */
const formatPhone = (digits) => {
  const d = String(digits || '');
  if (d.length === 12 && d.startsWith('91')) return `+91 ${d.slice(2, 7)} ${d.slice(7)}`;
  return d ? `+${d}` : '';
};

/** Template values may not contain new lines, tabs or more than 4 spaces in a row (Meta rule) */
const param = (value, max = 900) => {
  const text = String(value ?? '').replace(/[\r\n\t]+/g, ' ').replace(/ {4,}/g, '   ').trim();
  return (text || '-').slice(0, max);
};

const describeError = (body, status) => {
  const e = body?.error || {};
  const detail = e.error_data?.details || e.message || `HTTP ${status}`;
  return { code: e.code || status, message: detail };
};

const call = async (method, path, { json, form } = {}) => {
  // Switched off: nothing reaches Meta, whatever asks (sends, uploads, the admin set-up tools)
  if (!isWhatsAppEnabled()) return { ok: false, status: 0, body: null, error: { code: 0, message: WHATSAPP_OFF } };
  const s = settings();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${s.base}/${s.version}/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${s.token}`,
        ...(json ? { 'Content-Type': 'application/json' } : {}),
      },
      body: json ? JSON.stringify(json) : form,
      signal: controller.signal,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.error) return { ok: false, status: res.status, body, error: describeError(body, res.status) };
    return { ok: true, status: res.status, body };
  } catch (error) {
    const message = error.name === 'AbortError' ? 'WhatsApp did not answer in time' : `Could not reach WhatsApp: ${error.message}`;
    return { ok: false, status: 0, body: null, error: { code: 0, message } };
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Upload a file (e.g. the PO PDF) so it can be attached to a message.
 * @returns {Promise<{ success, mediaId?, error? }>}
 */
const uploadMedia = async (buffer, { fileName, mimeType = 'application/pdf' }) => {
  const blocker = whatsappBlocker();
  if (blocker) return { success: false, error: blocker };
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', mimeType);
  form.append('file', new Blob([buffer], { type: mimeType }), fileName);
  const res = await call('POST', `${settings().phoneNumberId}/media`, { form });
  if (!res.ok) {
    logger.error('WhatsApp media upload failed', { fileName, error: res.error.message });
    return { success: false, error: res.error.message, code: res.error.code };
  }
  return { success: true, mediaId: res.body.id };
};

/**
 * Send an approved template message.
 * @param {Object} message - { to, template, bodyParams: [], document?: { mediaId, fileName }, buttonParam? }
 * @returns {Promise<{ success, messageId?, to, error?, code? }>}
 */
const sendTemplate = async ({ to, template, bodyParams = [], document, buttonParam, language }) => {
  const blocker = whatsappBlocker();
  const number = normalizePhone(to);
  if (blocker) return { success: false, to: number, error: blocker };
  if (!number) return { success: false, to: '', error: 'No valid WhatsApp number' };

  const components = [];
  if (document?.mediaId) {
    components.push({ type: 'header', parameters: [{ type: 'document', document: { id: document.mediaId, filename: document.fileName } }] });
  }
  if (bodyParams.length) {
    components.push({ type: 'body', parameters: bodyParams.map((p) => ({ type: 'text', text: param(p) })) });
  }
  if (buttonParam) {
    components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: String(buttonParam) }] });
  }

  const res = await call('POST', `${settings().phoneNumberId}/messages`, {
    json: {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: number,
      type: 'template',
      template: { name: template, language: { code: language || settings().language }, components },
    },
  });
  if (!res.ok) {
    logger.error('WhatsApp send failed', { to: number, template, error: res.error.message, code: res.error.code });
    return { success: false, to: number, error: res.error.message, code: res.error.code };
  }
  const messageId = res.body.messages?.[0]?.id;
  logger.info('WhatsApp sent', { to: number, template, messageId });
  return { success: true, to: number, messageId };
};

/** Check the credentials: the sending number's details as Meta sees them */
const verifyConnection = async () => {
  const blocker = whatsappBlocker();
  if (blocker) return { success: false, error: blocker };
  const res = await call('GET', `${settings().phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`);
  if (!res.ok) return { success: false, error: res.error.message, code: res.error.code };
  return { success: true, number: res.body.display_phone_number, name: res.body.verified_name, quality: res.body.quality_rating };
};

/** Templates of the business account (name, status, category) */
const listTemplates = async () => {
  const s = settings();
  if (!s.businessAccountId || !s.token) return { success: false, error: 'WHATSAPP_BUSINESS_ACCOUNT_ID and WHATSAPP_ACCESS_TOKEN are needed' };
  const res = await call('GET', `${s.businessAccountId}/message_templates?fields=name,status,category,language,rejected_reason&limit=200`);
  if (!res.ok) return { success: false, error: res.error.message };
  return { success: true, templates: res.body.data || [] };
};

/** Submit a template for Meta's approval */
const createTemplate = async (definition) => {
  const s = settings();
  if (!s.businessAccountId || !s.token) return { success: false, error: 'WHATSAPP_BUSINESS_ACCOUNT_ID and WHATSAPP_ACCESS_TOKEN are needed' };
  const res = await call('POST', `${s.businessAccountId}/message_templates`, { json: definition });
  if (!res.ok) return { success: false, error: res.error.message };
  return { success: true, id: res.body.id, status: res.body.status };
};

/**
 * Upload a sample file for a template example (Meta's resumable upload); returns the handle that a template
 * with a PDF header needs when it is submitted.
 */
const uploadSampleHandle = async (buffer, { fileName = 'sample.pdf', mimeType = 'application/pdf' } = {}) => {
  const s = settings();
  if (!s.appId || !s.token) return { success: false, error: 'WHATSAPP_APP_ID and WHATSAPP_ACCESS_TOKEN are needed' };
  const start = await call('POST', `${s.appId}/uploads?file_name=${encodeURIComponent(fileName)}&file_length=${buffer.length}&file_type=${encodeURIComponent(mimeType)}`);
  if (!start.ok) return { success: false, error: start.error.message };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${s.base}/${s.version}/${start.body.id}`, {
      method: 'POST',
      headers: { Authorization: `OAuth ${s.token}`, file_offset: '0' },
      body: buffer,
      signal: controller.signal,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.h) return { success: false, error: describeError(body, res.status).message };
    return { success: true, handle: body.h };
  } catch (error) {
    return { success: false, error: error.message };
  } finally {
    clearTimeout(timer);
  }
};

/** Meta signs every delivery update with the app secret (header X-Hub-Signature-256) */
const isValidSignature = (rawBody, signatureHeader) => {
  const secret = settings().appSecret;
  if (!secret || !signatureHeader || !rawBody) return false;
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signatureHeader));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

module.exports = {
  settings,
  isWhatsAppEnabled,
  WHATSAPP_OFF,
  isWhatsAppConfigured,
  whatsappBlocker,
  monthlyLimit,
  normalizePhone,
  formatPhone,
  param,
  uploadMedia,
  sendTemplate,
  verifyConnection,
  listTemplates,
  createTemplate,
  uploadSampleHandle,
  isValidSignature,
};
