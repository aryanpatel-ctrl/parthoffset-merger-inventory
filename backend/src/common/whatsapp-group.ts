/** A WhatsApp group's id as WhatsApp gives it: digits (and a dash and digits for an older group), then the group suffix */
export const WHATSAPP_GROUP_ID = /^[0-9]+(-[0-9]+)?@g\.us$/;

export const isWhatsAppGroupId = (value: unknown): value is string => typeof value === 'string' && WHATSAPP_GROUP_ID.test(value.trim());
