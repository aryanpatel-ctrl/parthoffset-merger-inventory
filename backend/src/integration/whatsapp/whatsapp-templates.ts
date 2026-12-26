import { DEFAULT_TIME_ZONE } from '../../common/local-dates';
import { day, dayTime, inr, itemSummary } from '../mail/format';

/**
 * The eleven WhatsApp templates Meta approved for the current app (whatsappTemplates.js), kept by their names and
 * parameters exactly: the body values {{1}}, {{2}} … in order, and the URL button's changing end (the template's
 * fixed start is the public address plus /vendor-quote/ or /vendor-po/). A template is never sent with other values
 * than these: Meta refuses a message whose parameters do not match the approved template.
 */
export const TEMPLATE_NAMES = {
  rfqRequest: 'rfq_request',
  rfqReminder: 'rfq_reminder',
  rfqDeadline: 'rfq_deadline_changed',
  rfqWithdrawn: 'rfq_withdrawn',
  poOrder: 'po_order',
  poRevised: 'po_revised',
  poCancelled: 'po_cancelled',
  poOnHold: 'po_on_hold',
  poHoldReminder: 'po_hold_reminder',
  poResumed: 'po_resumed',
  poDeliveryReminder: 'po_delivery_reminder',
  // Ours (owner 2026-12-26), for WhatsApp Web: with Meta's own API it needs Meta's approval first
  operatorLink: 'operator_link',
} as const;

export type TemplateName = (typeof TEMPLATE_NAMES)[keyof typeof TEMPLATE_NAMES];

/** How many body values each template takes, and whether it has the URL button / the PDF header */
export const TEMPLATE_SHAPES: Record<TemplateName, { params: number; button: boolean; document: boolean }> = {
  rfq_request: { params: 5, button: true, document: false },
  rfq_reminder: { params: 3, button: true, document: false },
  rfq_deadline_changed: { params: 4, button: true, document: false },
  rfq_withdrawn: { params: 3, button: false, document: false },
  po_order: { params: 6, button: true, document: true },
  po_revised: { params: 7, button: true, document: true },
  po_cancelled: { params: 4, button: false, document: false },
  po_on_hold: { params: 3, button: false, document: false },
  po_hold_reminder: { params: 4, button: false, document: false },
  po_resumed: { params: 3, button: false, document: false },
  po_delivery_reminder: { params: 4, button: false, document: false },
  operator_link: { params: 1, button: true, document: false },
};

export interface TemplateMessage { template: TemplateName; bodyParams: string[]; buttonParam?: string }

/**
 * The button's changing end for one of our links: what follows the public page's route, i.e. "<company>/<token>"
 * for /public/supplier-quote/<company>/<token> (the approved button adds it to /vendor-quote/)
 */
export const buttonParamOf = (linkPath: string): string => linkPath.split('/').filter(Boolean).slice(-2).join('/');

const tz = DEFAULT_TIME_ZONE;

export const rfqRequest = ({ supplierName, companyName, number, lines, quoteDeadline, linkPath, timeZone = tz }: { supplierName: string; companyName: string; number: string; lines: { itemName: string; quantity: number; uom: string }[]; quoteDeadline: string | null; linkPath: string; timeZone?: string }): TemplateMessage => ({
  template: TEMPLATE_NAMES.rfqRequest,
  bodyParams: [supplierName, companyName, number, itemSummary(lines), dayTime(quoteDeadline, timeZone)],
  buttonParam: buttonParamOf(linkPath),
});

export const rfqReminder = ({ supplierName, number, quoteDeadline, linkPath, timeZone = tz }: { supplierName: string; number: string; quoteDeadline: string | null; linkPath: string; timeZone?: string }): TemplateMessage => ({
  template: TEMPLATE_NAMES.rfqReminder,
  bodyParams: [supplierName, number, dayTime(quoteDeadline, timeZone)],
  buttonParam: buttonParamOf(linkPath),
});

export const rfqDeadline = ({ supplierName, number, quoteDeadline, reason, linkPath, timeZone = tz }: { supplierName: string; number: string; quoteDeadline: string | null; reason?: string | null; linkPath: string; timeZone?: string }): TemplateMessage => ({
  template: TEMPLATE_NAMES.rfqDeadline,
  bodyParams: [supplierName, number, dayTime(quoteDeadline, timeZone), reason || 'No other changes'],
  buttonParam: buttonParamOf(linkPath),
});

/** The reason stays internal on the platform: the template's third value is its own default */
export const rfqWithdrawn = ({ supplierName, number, reason }: { supplierName: string; number: string; reason?: string | null }): TemplateMessage => ({
  template: TEMPLATE_NAMES.rfqWithdrawn,
  bodyParams: [supplierName, number, reason || 'No action is needed from you'],
});

export const poOrder = ({ supplierName, number, companyName, totalAmount, deliveryDate, note, linkPath, timeZone = tz }: { supplierName: string; number: string; companyName: string; totalAmount: number; deliveryDate: string | null; note?: string | null; linkPath: string; timeZone?: string }): TemplateMessage => ({
  template: TEMPLATE_NAMES.poOrder,
  bodyParams: [supplierName, number, companyName, inr(totalAmount), day(deliveryDate, timeZone), note ? `Message from the buyer: ${note}` : `Please quote ${number} on your invoice and delivery challan.`],
  buttonParam: buttonParamOf(linkPath),
});

export const poRevised = ({ supplierName, number, revision, previousTotal, reason, totalAmount, deliveryDate, linkPath, timeZone = tz }: { supplierName: string; number: string; revision: number; previousTotal: number | null; reason: string | null; totalAmount: number; deliveryDate: string | null; linkPath: string; timeZone?: string }): TemplateMessage => ({
  template: TEMPLATE_NAMES.poRevised,
  bodyParams: [supplierName, number, String(revision), previousTotal !== null ? inr(previousTotal) : '-', reason || '-', inr(totalAmount), day(deliveryDate, timeZone)],
  buttonParam: buttonParamOf(linkPath),
});

export const poCancelled = ({ supplierName, number, companyName, reason }: { supplierName: string; number: string; companyName: string; reason?: string | null }): TemplateMessage => ({
  template: TEMPLATE_NAMES.poCancelled,
  bodyParams: [supplierName, number, companyName, reason || '-'],
});

/** Put on hold / still on hold (since when) / resumed; the reason for the hold is internal and never sent */
export const poHoldNotice = ({ supplierName, number, companyName, kind, since, timeZone = tz }: { supplierName: string; number: string; companyName: string; kind: 'held' | 'reminder' | 'resumed'; since?: Date | string | null; timeZone?: string }): TemplateMessage => ({
  template: { held: TEMPLATE_NAMES.poOnHold, reminder: TEMPLATE_NAMES.poHoldReminder, resumed: TEMPLATE_NAMES.poResumed }[kind],
  bodyParams: kind === 'reminder' ? [supplierName, number, companyName, day(since ?? null, timeZone)] : [supplierName, number, companyName],
});

export const poDeliveryReminder = ({ supplierName, number, companyName, dueDate, timeZone = tz }: { supplierName: string; number: string; companyName: string; dueDate: string; timeZone?: string }): TemplateMessage => ({
  template: TEMPLATE_NAMES.poDeliveryReminder,
  bodyParams: [supplierName, number, companyName, day(dueDate, timeZone)],
});

/** The operator's personal link to their job (one message; every next job shows on the same link) */
export const operatorLink = ({ name, linkPath }: { name: string; linkPath: string }): TemplateMessage => ({ template: TEMPLATE_NAMES.operatorLink, bodyParams: [name], buttonParam: buttonParamOf(linkPath) });

/** Refuses a message that does not fit its approved template (a programming error, never sent to Meta) */
export const checkShape = (m: TemplateMessage, withDocument: boolean): void => {
  const shape = TEMPLATE_SHAPES[m.template];
  if (!shape) throw new Error(`Unknown WhatsApp template ${m.template}`);
  if (m.bodyParams.length !== shape.params) throw new Error(`${m.template} takes ${shape.params} values, not ${m.bodyParams.length}`);
  if (shape.button !== !!m.buttonParam) throw new Error(`${m.template} ${shape.button ? 'needs' : 'has no'} a button value`);
  if (shape.document !== withDocument) throw new Error(`${m.template} ${shape.document ? 'needs' : 'takes no'} a PDF`);
};
