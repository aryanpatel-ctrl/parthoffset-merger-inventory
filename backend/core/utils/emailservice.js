/**
 * emailService.js
 * -----------------------------------------------------------------------
 * Centralized email sending utility using Nodemailer (SMTP).
 *
 * SETUP REQUIRED:
 * 1. npm install nodemailer
 * 2. Add these to your .env file:
 *      SMTP_HOST=smtp.yourprovider.com
 *      SMTP_PORT=587
 *      SMTP_SECURE=false          // true for port 465
 *      SMTP_USER=your_smtp_user
 *      SMTP_PASS=your_smtp_password
 *      SMTP_FROM_NAME=Parthoffset ERP
 *      SMTP_FROM_EMAIL=noreply@parthoffset.com
 *
 * If you already have an email utility elsewhere in the project, you can
 * safely DELETE this file and just point dieDrawing.service.js to the
 * existing one instead — just keep the same sendEmail({to, subject, html})
 * function signature so nothing else needs to change.
 * -----------------------------------------------------------------------
 */

const nodemailer = require("nodemailer");
const logger = require("./logger"); // adjust path if different in your project

let transporter = null;

function getTransporter() {
  if (transporter) return transporter;

  transporter = nodemailer.createTransport({
    host: process.env.PROCESS_SMTP_HOST || process.env.SMTP_HOST || "smtp.gmail.com",
    port: Number(process.env.PROCESS_SMTP_PORT) || Number(process.env.SMTP_PORT) || 587,
    secure: process.env.PROCESS_SMTP_SECURE !== undefined ? process.env.PROCESS_SMTP_SECURE === "true" : process.env.SMTP_SECURE === "true",
    auth: {
      user: process.env.PROCESS_SMTP_USER || process.env.SMTP_USER,
      pass: process.env.PROCESS_SMTP_PASS || process.env.SMTP_PASS,
    },
    requireTLS: true,
  });

  return transporter;
}

/**
 * Sends an email.
 * @param {Object} options
 * @param {string|string[]} options.to - recipient email(s)
 * @param {string} options.subject
 * @param {string} options.html
 * @param {Array}  [options.attachments] - nodemailer attachment array (optional)
 * @param {string} [options.messageId] - custom Message-ID so replies can be threaded/matched later
 * @returns {Promise<Object>} nodemailer info object (contains messageId)
 */
async function sendEmail({ to, cc, bcc, subject, html, attachments = [], messageId, inReplyTo, references }) {
  if (!to) {
    throw new Error("sendEmail: 'to' is required");
  }

  const fromEmail = process.env.PROCESS_MAIL_FROM_EMAIL || process.env.PROCESS_SMTP_USER || process.env.MAIL_FROM_EMAIL || process.env.SMTP_FROM_EMAIL || process.env.SMTP_USER;
  const fromName = process.env.PROCESS_MAIL_FROM_NAME || process.env.MAIL_FROM_NAME || process.env.SMTP_FROM_NAME || "Parthoffset ERP";

  const mailOptions = {
    from: `"${fromName}" <${fromEmail}>`,
    to,
    subject,
    html,
    attachments,
  };

  if (cc) {
    mailOptions.cc = cc;
  }
  if (bcc) {
    mailOptions.bcc = bcc;
  }

  // Custom Message-ID lets us match vendor replies reliably later (Phase 2)
  if (messageId) {
    mailOptions.messageId = messageId;
  }
  if (inReplyTo) {
    mailOptions.inReplyTo = inReplyTo;
  }
  if (references) {
    mailOptions.references = references;
  }

  try {
    const info = await getTransporter().sendMail(mailOptions);
    logger.info("Email sent", { to, subject, messageId: info.messageId });
    return info;
  } catch (err) {
    logger.error("Email send failed", { to, subject, error: err.message });
    throw err;
  }
}

module.exports = { sendEmail };