import { TemplateMessage } from '../whatsapp-templates';

/**
 * The words and layout of each message on WhatsApp Web: the approved Meta template of the same name, as the owner copied
 * the words from the WhatsApp Manager and showed the layout on the phone (2026-12-07): the greeting on its own line, short
 * paragraphs, the "Purchase team" footer, then where the template has a button its label in bold with the link under it.
 * {{1}}, {{2}} … are the message's own values, in order (the company's name is one of them: never written here).
 *
 * WhatsApp Web has no buttons (the library's are dead) and a link cannot be hidden behind words, so the address shows.
 * *text* is bold and _text_ italic in WhatsApp.
 */
const FOOTER = '_Purchase team_';

const BODY: Record<string, string> = {
  rfq_request: 'Dear {{1}},\n\n{{2}} requests your quotation for RFQ {{3}}.\nItems: {{4}}\n\nPlease submit it before {{5}}. If you cannot supply these items, you can tell us on the same page.\n\nThank you.',
  rfq_reminder: 'Dear {{1}},\n\nThis is a reminder that we have not yet received your quotation for RFQ {{2}}.\n\nPlease submit it before {{3}}.\n\nThank you.',
  rfq_deadline_changed: 'Dear {{1}},\n\nThe quotation deadline for RFQ {{2}} has changed.\nNew deadline: {{3}}.\nNote: {{4}}\n\nThank you.',
  rfq_withdrawn: 'Dear {{1}},\n\nWe no longer need your quotation for RFQ {{2}}. Please disregard our earlier request.\nNote: {{3}}\n\nThank you for your time.',
  po_order: 'Dear {{1}},\n\nPlease find attached purchase order {{2}} from {{3}}.\nTotal: {{4}}\nDeliver by: {{5}}\n\n{{6}}\n\nPlease confirm the order and your delivery date using the link below.',
  po_revised: 'Dear {{1}},\n\nPurchase order {{2}} has been revised (revision {{3}}). It replaces the earlier version (total {{4}}).\nChange: {{5}}\nNew total: {{6}}\nDeliver by: {{7}}\n\nPlease confirm this version again using the link below.',
  po_cancelled: 'Dear {{1}},\n\nPurchase order {{2}} from {{3}} has been cancelled. Please do not dispatch these items.\nReason: {{4}}\n\nIf goods are already on the way, please contact us.',
  po_on_hold: 'Dear {{1}},\n\nPurchase order {{2}} from {{3}} is on hold for now. Please do not dispatch these items until we confirm.\n\nIf goods are already on the way, please contact us.',
  po_hold_reminder: 'Dear {{1}},\n\nA reminder: purchase order {{2}} from {{3}} is still on hold (since {{4}}).\n\nPlease do not dispatch these items until we confirm.',
  po_resumed: 'Dear {{1}},\n\nPurchase order {{2}} from {{3}} is no longer on hold.\n\nPlease go ahead with it as agreed.',
  po_delivery_reminder: 'Dear {{1}},\n\nA reminder: purchase order {{2}} from {{3}} was due on {{4}} and the goods have not reached us yet.\n\nPlease send them, or tell us the new delivery date.',
  operator_link: 'નમસ્તે {{1}},\nતમારું કામ આ લિંક પર દેખાશે. આ મેસેજ સાચવી રાખો, દર વખતે આ જ લિંક ખોલો.\n\nनमस्ते {{1}},\nआपका काम इस लिंक पर दिखेगा। यह मैसेज संभाल कर रखें, हर बार यही लिंक खोलें।',
};
/** To our own people: not signed by the purchase team */
const INTERNAL = ['operator_link'];

/** Where a template has a button: the button's words and the public page it opens */
const BUTTON: Record<string, { label: string; page: string }> = {
  rfq_request: { label: 'Submit quotation', page: 'vendor-quote' },
  rfq_reminder: { label: 'Submit quotation', page: 'vendor-quote' },
  rfq_deadline_changed: { label: 'Submit quotation', page: 'vendor-quote' },
  po_order: { label: 'View & confirm order', page: 'vendor-po' },
  po_revised: { label: 'View & confirm order', page: 'vendor-po' },
  operator_link: { label: 'કામ ખોલો / काम खोलें', page: 'operator' },
};

export const plainTextOf = (m: TemplateMessage, publicUrl: string): string => {
  const body = BODY[m.template];
  if (!body) return m.bodyParams.join('\n');
  const words = body.replace(/\{\{(\d+)\}\}/g, (_, n: string) => m.bodyParams[Number(n) - 1] ?? '-');
  const button = BUTTON[m.template];
  const link = button && m.buttonParam ? `\n\n👉 *${button.label}*\n${publicUrl.replace(/\/+$/, '')}/${button.page}/${m.buttonParam}` : '';
  return INTERNAL.includes(m.template) ? `${words}${link}` : `${words}\n\n${FOOTER}${link}`;
};
