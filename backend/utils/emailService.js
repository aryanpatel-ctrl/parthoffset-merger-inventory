const nodemailer = require("nodemailer");

/**
 * Email Service utility based on NodeMailer.
 */
const sendEmail = async (option) => {
  try {
    const resolvedHost = process.env.ARTWORK_SMTP_HOST || process.env.SMTP_HOST || "smtp.office365.com";
    const transporter = nodemailer.createTransport({
      host: resolvedHost,
      port: Number(process.env.ARTWORK_SMTP_PORT) || Number(process.env.SMTP_PORT) || 587,
      secure: process.env.ARTWORK_SMTP_SECURE !== undefined ? process.env.ARTWORK_SMTP_SECURE === 'true' : process.env.SMTP_SECURE === 'true',
      auth: {
        user: process.env.ARTWORK_SMTP_USER || process.env.SMTP_USER,
        pass: process.env.ARTWORK_SMTP_PASS || process.env.SMTP_PASS,
      },
      // STARTTLS required; the server certificate is verified and Node's default TLS versions / ciphers are used
      requireTLS: true,
    });

    const fromEmail = option.fromEmail || process.env.ARTWORK_MAIL_FROM_EMAIL || process.env.ARTWORK_SMTP_USER || process.env.MAIL_FROM_EMAIL || process.env.SMTP_USER;
    const fromName = option.fromName || process.env.ARTWORK_MAIL_FROM_NAME || process.env.MAIL_FROM_NAME || 'ParthOffset ERP';

    const mailOptions = {
      from: `"${fromName}" <${fromEmail}>`,
      to: option.email,
      ...(option.cc && { cc: option.cc }),
      ...(option.bcc && { bcc: option.bcc }),
      subject: option.subject,
      text: option.text || option.message,
      html: option.html,
      ...(option.messageId && { messageId: option.messageId }),
      ...(option.inReplyTo && { inReplyTo: option.inReplyTo }),
      ...(option.references && { references: option.references }),
      ...(option.headers && { headers: option.headers })
    };

    console.log(`[Email Service] Attempting to send email to: ${option.email}`);
    const info = await transporter.sendMail(mailOptions);
    
    // Extract actual Exchange/SMTP Message-ID from the response if it was rewritten
    // The response format is typically like: "250 2.0.0 OK <BY3PR09MB...namprd09.prod.outlook.com> [Hostname...]"
    let actualMessageId = info.messageId;
    if (info.response) {
      const match = info.response.match(/<([^>@]+@[^>]+)>/) || info.response.match(/<([^>]+)>/);
      if (match && match[1]) {
        actualMessageId = `<${match[1]}>`;
        console.log(`[Email Service] Extracted actual Exchange/SMTP Message-ID: ${actualMessageId}`);
      }
    }
    
    console.log(`[Email Service] Email sent successfully. Used Message-ID: ${actualMessageId}`);
    return { success: true, messageId: actualMessageId };
  } catch (error) {
    console.error(`[Email Service] Error sending email:`, error);
    return { success: false, error: error.message };
  }
};

const L = require('../core/utils/emailLetterhead');

const portalUrl = () => (process.env.FRONTEND_URL || process.env.frontend_url || 'http://localhost:5174').replace(/\/+$/, '');
const DAY = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });

/** Welcome email with the sign-in details, on the company letterhead (owner's design 2026-10-28) */
const welcomeEmail = ({ name, userName, password }) => {
  const c = L.companyFromEnv();
  const app = `${c.name} ERP`;
  const login = `${portalUrl()}/admin/sign-in`;
  const subject = `Welcome to ${app} - Your Account Credentials`;
  const html = L.page({
    title: subject,
    preheader: `Your ${app} account is ready`,
    company: c,
    heading: 'Account Created',
    meta: [['Account', 'New user'], ['Date', DAY.format(new Date())]],
    footerNote: 'This email contains sign-in details meant only for you.',
    body: [
      L.intro('', `Hello ${L.b(name || userName || '')},<br>Welcome to the ${L.b(app)} platform. Your account has been created and is ready to use. Your sign-in credentials are given below.`),
      L.summary('Sign-in credentials', [{ label: 'Username', value: userName }, { label: 'Password', value: password }]),
      L.note('Security', 'Please keep these credentials confidential and change your password after your first sign-in. Do not share them with anyone.'),
      L.button(login, 'Portal Login', { showLink: false }),
      L.closing(`Regards,<br>${L.b(app)}`),
    ].join(''),
  });
  const text = `Hello ${name || userName},\n\nWelcome to ${app}. Your account is ready.\n\nUsername: ${userName}\nPassword: ${password}\n\nSign in: ${login}\nPlease change your password after your first sign-in.\n\n${app}`;
  return { subject, html, text };
};

/** Password reset link (valid 1 hour), on the company letterhead */
const passwordResetEmail = ({ name, resetUrl }) => {
  const c = L.companyFromEnv();
  const app = `${c.name} ERP`;
  const subject = `Password Reset Request - ${app}`;
  const html = L.page({
    title: subject,
    preheader: `Reset your ${app} password (link valid for 1 hour)`,
    company: c,
    heading: 'Password Reset',
    meta: [['Account', name || ''], ['Date', DAY.format(new Date())]],
    footerNote: 'This email contains a sign-in link meant only for you.',
    body: [
      L.intro('', `Hello ${L.b(name || '')},<br>You asked to reset the password of your ${L.b(app)} account. Use the button below to set a new password.`),
      L.button(resetUrl, 'Reset Password'),
      L.note('Note', 'This link is valid for 1 hour. If you did not ask for a password reset, please ignore this email: your password stays as it is.'),
      L.closing(`Regards,<br>${L.b(app)}`),
    ].join(''),
  });
  const text = `Hello ${name || ''},\n\nYou asked to reset the password of your ${app} account. Set a new password here (valid for 1 hour):\n${resetUrl}\n\nIf you did not ask for this, ignore this email.\n\n${app}`;
  return { subject, html, text };
};

/**
 * Sends welcome credentials to a new user.
 */
const sendWelcomeEmail = async (email, name, userName, password) => {
  const message = welcomeEmail({ name, userName, password });
  return sendEmail({ email, subject: message.subject, html: message.html, message: message.text });
};

module.exports = {
  sendEmail,
  sendWelcomeEmail,
  welcomeEmail,
  passwordResetEmail,
};
