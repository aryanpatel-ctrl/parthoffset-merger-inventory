const nodemailer = require('nodemailer');
const logger = require('../../utils/logger');

/**
 * Outgoing email for business documents (RFQs, reminders, notifications).
 *
 * Settings come from .env:
 *   SMTP_HOST, SMTP_PORT, SMTP_SECURE ("true" for port 465), SMTP_USER, SMTP_PASS,
 *   MAIL_FROM_EMAIL (defaults to SMTP_USER), MAIL_FROM_NAME
 *
 * Never throws: every send resolves to { success, messageId?, error? } so one bad address
 * cannot stop the other emails of a batch.
 */

let transporter = null;
let transporterKey = null;

const settings = () => ({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT) || 587,
  secure: process.env.SMTP_SECURE === 'true',
  user: process.env.SMTP_USER,
  pass: process.env.SMTP_PASS,
  fromEmail: process.env.MAIL_FROM_EMAIL || process.env.SMTP_USER,
  fromName: process.env.MAIL_FROM_NAME || 'ParthOffset ERP',
});

/** True when enough settings exist to send mail */
const isEmailConfigured = () => {
  const s = settings();
  return Boolean(s.host && s.user && s.pass && s.fromEmail);
};

const getTransporter = () => {
  const s = settings();
  const key = `${s.host}|${s.port}|${s.secure}|${s.user}`;
  // Rebuild when settings change (e.g. .env edited and the server restarted with new values)
  if (!transporter || transporterKey !== key) {
    transporter = nodemailer.createTransport({
      host: s.host,
      port: s.port,
      secure: s.secure,
      auth: { user: s.user, pass: s.pass },
      pool: true,
      maxConnections: 3,
      // Fail fast instead of hanging a request when the mail server is unreachable
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 30000,
    });
    transporterKey = key;
  }
  return transporter;
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isValidEmail = (value) => EMAIL_PATTERN.test(String(value || '').trim());

/**
 * Send one email.
 * @param {Object} message - { to, subject, html, text, replyTo, cc, attachments }
 */
const sendMail = async ({ to, subject, html, text, replyTo, cc, attachments }) => {
  if (!isEmailConfigured()) {
    return { success: false, error: 'Email is not set up on the server (SMTP settings missing)' };
  }
  if (!isValidEmail(to)) {
    return { success: false, error: `Invalid email address: ${to || '(empty)'}` };
  }
  const s = settings();
  try {
    const info = await getTransporter().sendMail({
      from: `"${s.fromName}" <${s.fromEmail}>`,
      to,
      cc: cc || undefined,
      replyTo: replyTo || undefined,
      subject,
      html,
      text,
      // e.g. [{ filename: 'PO-2026-0001.pdf', content: <Buffer>, contentType: 'application/pdf' }]
      attachments: attachments && attachments.length ? attachments : undefined,
    });
    logger.info('Email sent', { to, subject, messageId: info.messageId });
    return { success: true, messageId: info.messageId };
  } catch (error) {
    logger.error('Email failed', { to, subject, error: error.message });
    return { success: false, error: error.message };
  }
};

/** Check the SMTP login without sending anything */
const verifyConnection = async () => {
  if (!isEmailConfigured()) return { success: false, error: 'SMTP settings missing' };
  try {
    await getTransporter().verify();
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
};

module.exports = {
  sendMail,
  isEmailConfigured,
  isValidEmail,
  verifyConnection,
  getMailFrom: () => settings().fromEmail,
};
