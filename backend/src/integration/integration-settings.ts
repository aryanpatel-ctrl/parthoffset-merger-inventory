import { z } from 'zod';
import { zId } from '../common/fields';
import { SettingDefinition } from '../core/settings/settings.service';

/** The outside world's settings (per tenant or company; set with PUT /admin/settings/:key, settings_manage) */
export const LETTERHEAD = 'company.letterhead';
export const MAIL_REPLY_TO = 'mail.reply_to';
export const MAIL_ALERTS = 'mail.alert_emails';
export const WHATSAPP_MONTHLY_LIMIT = 'whatsapp.monthly_limit';
export const PO_HOLD_REMINDER_DAYS = 'po.hold_reminder_days';

const emails = z.array(z.email().transform((e) => e.toLowerCase())).max(20);

export const letterheadSchema = z.object({
  address: z.string().trim().max(300).optional(),
  phone: z.string().trim().max(60).optional(),
  email: z.email().optional(),
  website: z.url().optional(),
  // What emails load as the logo (a public https address); without it the logo file is attached to each email
  logoUrl: z.url().optional(),
  // The logo uploaded as the company's file (PNG or JPEG): on the PDFs, and in emails without a logoUrl
  logoFileId: zId().optional(),
}).strict();
export type LetterheadSetting = z.infer<typeof letterheadSchema>;

export const alertSchema = z.object({
  // Supplier responses (besides the buyer), copies of the purchase alerts
  purchase: emails.default([]),
  // ArtWork sent to the client, the client's decision (the current app's ADMIN_EMAIL)
  artwork: emails.default([]),
  // Vendors' answers on process steps
  processSteps: emails.default([]),
}).strict();
export type AlertSetting = z.infer<typeof alertSchema>;

export const INTEGRATION_SETTINGS: SettingDefinition[] = [
  { key: LETTERHEAD, label: 'The company letterhead on emails and PDFs (address, phone, email, website, logo)', schema: letterheadSchema, default: {}, scopes: ['tenant', 'company'] },
  { key: MAIL_REPLY_TO, label: 'Replies to emails sent to suppliers go to this address (none: the buyer who sent it)', schema: z.email().nullable(), default: null, scopes: ['tenant', 'company'] },
  { key: MAIL_ALERTS, label: 'Who gets the internal alerts, by area (purchase, artwork, processSteps)', schema: alertSchema, default: { purchase: [], artwork: [], processSteps: [] }, scopes: ['tenant', 'company'] },
  { key: WHATSAPP_MONTHLY_LIMIT, label: 'At most this many WhatsApp messages in a calendar month (0: no limit)', schema: z.number().int().min(0).max(1000000), default: 500, scopes: ['tenant'] },
  { key: PO_HOLD_REMINDER_DAYS, label: 'A supplier with a PO on hold is reminded every this many days', schema: z.number().int().min(1).max(60), default: 3, scopes: ['tenant', 'company'] },
];
