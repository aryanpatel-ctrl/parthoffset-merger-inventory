import { DEFAULT_WORDING } from './mail/letterhead';
import { z } from 'zod';
import { zId } from '../common/fields';
import { SettingDefinition } from '../core/settings/settings.service';

/** The outside world's settings (per tenant or company; set with PUT /admin/settings/:key, settings_manage) */
export const LETTERHEAD = 'company.letterhead';
export const MAIL_REPLY_TO = 'mail.reply_to';
export const MAIL_ALERTS = 'mail.alert_emails';
export const WHATSAPP_MONTHLY_LIMIT = 'whatsapp.monthly_limit';
export const PO_HOLD_REMINDER_DAYS = 'po.hold_reminder_days';
/** The words on documents and emails (owner 2026-11-22: were typed): sign-offs and each document's note */
export const DOCUMENT_WORDING = 'documents.wording';
/** The RFQ's automatic reminder (owner 2026-11-22: were typed 24 and 12 hours): how long before the deadline, and how long after the invitation at least */
export const RFQ_AUTO_REMINDER = 'rfq.auto_reminder';
export interface RfqAutoReminderSetting { hoursBefore: number; minHoursAfterInvite: number }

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
  {
    key: DOCUMENT_WORDING, label: 'Words on documents and emails: the sign-off names and the note each PDF prints',
    schema: z.object({
      purchaseDepartment: z.string().trim().min(1).max(60), purchaseTeam: z.string().trim().min(1).max(60), productionDepartment: z.string().trim().min(1).max(60),
      poNote: z.string().trim().min(1).max(600), rfqNote: z.string().trim().min(1).max(600), debitNoteNote: z.string().trim().min(1).max(600), jobWorkNote: z.string().trim().min(1).max(600),
    }).partial(),
    default: DEFAULT_WORDING, scopes: ['tenant', 'company'],
  },
  {
    key: RFQ_AUTO_REMINDER, label: 'RFQ automatic reminder: hours before the quote deadline it goes (0: none), and the least hours after the supplier was invited',
    schema: z.object({ hoursBefore: z.number().int().min(0).max(72), minHoursAfterInvite: z.number().int().min(0).max(72) }),
    default: { hoursBefore: 24, minHoursAfterInvite: 12 }, scopes: ['tenant'],
  },
  { key: PO_HOLD_REMINDER_DAYS, label: 'A supplier with a PO on hold is reminded every this many days', schema: z.number().int().min(1).max(60), default: 3, scopes: ['tenant', 'company'] },
];
