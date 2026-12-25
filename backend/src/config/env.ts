import { z } from 'zod';

/**
 * Every setting the platform reads, checked once at start: a missing or wrong value stops the start with its name,
 * never a half-working server.
 */
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4300),
  // The app's own login: a role that does NOT bypass row-level security
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  // The company a login belongs to when the request names none (a single-company installation)
  DEFAULT_TENANT_CODE: z.string().min(1).optional(),
  // Test mode: /__test/session and /__test/reset for the parity tests; refused unless the database name ends in _test
  TEST_MODE: z.enum(['true', 'false']).default('false'),
  // Business events are processed every second in the background; tests turn it off and process them on demand
  OUTBOX_POLL: z.enum(['true', 'false']).default('true'),
  // Every Job Card's MR (its Job Material Demand) is reviewed before stock is held for it (owner 2026-11-11): the
  // default of the setting production.demand_review, which a company or plant may set either way. The test environment
  // turns the default off, so tests about other things keep a demand approved as it is made
  JOB_DEMAND_REVIEW: z.enum(['true', 'false']).default('true'),
  /** A Job Card's MR is made by its Create MR button (owner 2026-11-11); false: made with the Job Card */
  JOB_DEMAND_BUTTON: z.enum(['true', 'false']).default('true'),
  // The websites that may call this API from a browser (comma-separated origins: the current screens on another host
  // or port, through the compatibility layer /compat/admin). Not set: no cross-origin calls are answered
  CORS_ORIGINS: z.string().optional().transform((v, issue) => {
    const list = [...new Set(String(v ?? '').split(',').map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean))];
    for (const o of list) if (!/^https?:\/\/[^/\s]+$/.test(o)) issue.addIssue({ code: 'custom', message: `not an origin (scheme://host[:port]): ${o}` });
    return list;
  }),
  // Behind a reverse proxy (nginx on the server): which proxy's X-Forwarded-For to believe for the caller's address,
  // as Express's "trust proxy" (loopback: only a proxy on this machine; a number: that many hops). Not set: the
  // connection's own address. Without it behind nginx every caller is 127.0.0.1, and the failed-login lock-out
  // (per address + user name) would lock out the real user with anyone guessing his password
  TRUST_PROXY: z.string().optional().transform((v, issue) => {
    const t = String(v ?? '').trim();
    if (!t || t === 'false') return false;
    if (/^\d+$/.test(t)) return Number(t);
    if (['loopback', 'linklocal', 'uniquelocal', 'true'].includes(t) || /^[\d.:/a-f,\s]+$/i.test(t)) return t === 'true' ? 1 : t;
    issue.addIssue({ code: 'custom', message: `TRUST_PROXY: loopback, a hop count or addresses, not "${t}"` });
    return false;
  }),
  // The largest JSON or form body a request may send (the current app's 1 MB)
  BODY_LIMIT: z.string().regex(/^\d+(kb|mb)$/i).default('1mb'),

  // ---- The outside world (src/integration): every adapter is off ("disabled") until it is set up
  // Where the public pages are (the links in emails and WhatsApp messages: https://erp.example.com)
  PUBLIC_APP_URL: z.url().optional(),
  // Email: disabled (nothing sent, each message recorded as not sent) / smtp; memory: tests only (kept in the process)
  MAIL_TRANSPORT: z.enum(['disabled', 'smtp', 'memory']).default('disabled'),
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  // true for port 465 (TLS from the start); false: STARTTLS on 587
  SMTP_SECURE: z.enum(['true', 'false']).default('false'),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASSWORD: z.string().min(1).optional(),
  // The sending address; the name shown is the company's own (per tenant)
  MAIL_FROM_EMAIL: z.email().optional(),
  // Test servers: emails go only to these addresses (comma-separated; a "+tag" of one counts as it); every other
  // address is dropped and an email left with nobody is not sent. Not set (the real factory): no change
  MAIL_ALLOWED_RECIPIENTS: z.string().optional().transform((v, issue) => {
    const list = [...new Set(String(v ?? '').split(',').map((a) => a.trim().toLowerCase()).filter(Boolean))];
    for (const a of list) if (!z.email().safeParse(a).success) issue.addIssue({ code: 'custom', message: `not an email address: ${a}` });
    return list;
  }),
  // The WhatsApp switch: off unless "true" (nothing reaches Meta, each message recorded as not sent with the reason)
  WHATSAPP_ENABLED: z.enum(['true', 'false']).default('false'),
  // WhatsApp (Meta Cloud API, the approved templates): disabled / meta; memory: tests only
  WHATSAPP_TRANSPORT: z.enum(['disabled', 'meta', 'web', 'memory']).default('disabled'),
  // web: WhatsApp Web linked by QR code (whatsapp-web.js, src/integration/whatsapp/web): the login is kept in this folder
  WHATSAPP_WEB_SESSION_DIR: z.string().min(1).default('./storage/whatsapp-session'),
  // web: an installed Chrome / Chromium to use instead of the one puppeteer downloads (a server: /usr/bin/google-chrome-stable)
  WHATSAPP_WEB_CHROME_PATH: z.string().min(1).optional(),
  WHATSAPP_PHONE_NUMBER_ID: z.string().min(1).optional(),
  WHATSAPP_ACCESS_TOKEN: z.string().min(1).optional(),
  WHATSAPP_API_VERSION: z.string().min(1).default('v23.0'),
  WHATSAPP_API_BASE: z.url().default('https://graph.facebook.com'),
  WHATSAPP_TEMPLATE_LANGUAGE: z.string().min(2).default('en'),
  // Another approved version of a template on this account ("rfq_request=rfq_request_v2,rfq_reminder=rfq_reminder_v2"):
  // the same words, e.g. a button that opens another address. Not given: each template by its own name
  WHATSAPP_TEMPLATE_NAMES: z.string().optional().transform((v, issue) => {
    const names: Record<string, string> = {};
    for (const pair of String(v ?? '').split(',').map((p) => p.trim()).filter(Boolean)) {
      const [from = '', to = ''] = pair.split('=').map((s) => s.trim());
      if (!/^[a-z0-9_]+$/.test(from) || !/^[a-z0-9_]+$/.test(to)) issue.addIssue({ code: 'custom', message: `not a template name pair: ${pair}` });
      else names[from] = to;
    }
    return names;
  }),
  // Test servers: WhatsApp goes only to these numbers (comma-separated, any spacing; a 10-digit Indian mobile gets 91);
  // every other number is recorded as not sent, nothing reaches Meta. Not set (the real factory): no change
  WHATSAPP_ALLOWED_RECIPIENTS: z.string().optional().transform((v, issue) => {
    const list: string[] = [];
    for (const raw of String(v ?? '').split(',').map((a) => a.trim()).filter(Boolean)) {
      let digits = raw.replace(/\D/g, '');
      if (digits.startsWith('00')) digits = digits.slice(2);
      if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
      if (digits.length === 10) digits = `91${digits}`;
      if (digits.length < 11 || digits.length > 15) issue.addIssue({ code: 'custom', message: `not a phone number: ${raw}` });
      else if (!list.includes(digits)) list.push(digits);
    }
    return list;
  }),
  // Meta's webhook (POST /webhooks/whatsapp: delivery reports and suppliers' replies): every delivery is signed with the
  // app's secret (X-Hub-Signature-256), refused without it; the verify token is what Meta's webhook settings were
  // given (GET /webhooks/whatsapp answers its check only with it). Not set: the webhook refuses everything
  WHATSAPP_APP_SECRET: z.string().min(1).optional(),
  WHATSAPP_VERIFY_TOKEN: z.string().min(1).optional(),
  // Files (attachments, the letterhead logo): disabled / disk (FILE_STORAGE_DIR) / cloudinary (private raw files)
  FILE_STORAGE: z.enum(['disabled', 'disk', 'cloudinary']).default('disabled'),
  FILE_STORAGE_DIR: z.string().min(1).optional(),
  CLOUDINARY_CLOUD_NAME: z.string().min(1).optional(),
  CLOUDINARY_API_KEY: z.string().min(1).optional(),
  CLOUDINARY_API_SECRET: z.string().min(1).optional(),
  CLOUDINARY_FOLDER: z.string().min(1).default('parthoffset'),
  // The largest file accepted, in MB (Cloudinary's free plan takes raw files up to 10 MB)
  FILE_MAX_MB: z.coerce.number().positive().max(100).default(10),
  // The ink calculator's plate reader (Ghostscript, a separate program on the server)
  GHOSTSCRIPT_PATH: z.string().min(1).default('gs'),
  // Scheduled reminders (the RFQ's automatic reminder, POs on hold): off unless "true"; each reminder is claimed in
  // the database first, so several servers never send one twice
  SCHEDULER: z.enum(['true', 'false']).default('false'),
  SCHEDULER_INTERVAL_MINUTES: z.coerce.number().int().min(1).max(1440).default(60),
}).superRefine((env, issue) => {
  const need = (when: boolean, keys: (keyof typeof env)[], why: string) => {
    if (!when) return;
    for (const key of keys) if (!env[key]) issue.addIssue({ code: 'custom', path: [key], message: `required when ${why}` });
  };
  need(env.MAIL_TRANSPORT === 'smtp', ['SMTP_HOST', 'MAIL_FROM_EMAIL'], 'MAIL_TRANSPORT=smtp');
  need(env.WHATSAPP_TRANSPORT === 'web', ['PUBLIC_APP_URL'], 'WHATSAPP_TRANSPORT=web (the messages carry links)');
  need(env.WHATSAPP_TRANSPORT === 'meta', ['WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_ACCESS_TOKEN'], 'WHATSAPP_TRANSPORT=meta');
  need(env.FILE_STORAGE === 'disk', ['FILE_STORAGE_DIR'], 'FILE_STORAGE=disk');
  need(env.FILE_STORAGE === 'cloudinary', ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'], 'FILE_STORAGE=cloudinary');
  // The in-memory test doubles never stand in for a real server
  for (const key of ['MAIL_TRANSPORT', 'WHATSAPP_TRANSPORT'] as const) {
    if (env[key] === 'memory' && env.NODE_ENV !== 'test') issue.addIssue({ code: 'custom', path: [key], message: 'memory is for the tests only (NODE_ENV=test)' });
  }
});

export type Env = z.infer<typeof schema>;

export const loadEnv = (source: NodeJS.ProcessEnv = process.env): Env => {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Settings are not valid: ${problems}`);
  }
  return parsed.data;
};

export const ENV = Symbol('ENV');
