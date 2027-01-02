/**
 * Which business events notify whom, and what they say (domain: no database). The current app notifies in the app:
 *  - a client's ArtWork decision (Approved / Correction Required / Rejected) → the designer who sent the version
 *    (the version's designer, else the ArtWork's), with the current app's words
 *  - a vendor opening a process step's file (the current app: a die drawing's plate file) → the step's designer
 *  - a vendor's answer on a process step (the current app: its email reply) → the step's designer
 * Added (the events say notifyInternal): a supplier's quote or decline through the quote link → whoever made the RFQ;
 * a supplier's WhatsApp message about an RFQ → whoever made it, about a PO → the PO's buyer (the buyer who sent its RFQ
 * when it came from one, else whoever made it; owner decision 2026-10-31), in the current app's alertBuyer words; a
 * supplier's request to extend its quote's validity → whoever made the RFQ.
 * Nobody to name (no designer, an inactive user): the notification goes to Super Admins, as the current app's.
 */
export const KINDS = ['Approved', 'Correction Required', 'Rejected', 'System Notification'] as const;
export type Kind = (typeof KINDS)[number];

/** Who an event's notification is for */
export type Recipient = 'artwork_designer' | 'step_designer' | 'document_owner' | 'po_buyer' | 'right_holders';

export interface Built { kind: Kind; message: string; actor: string | null }
export interface NotificationRule { event: string; to: Recipient; build: (payload: Record<string, unknown>) => Built | null }

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const who = (name: unknown, email: unknown) => {
  const n = text(name);
  const e = text(email);
  return n && e ? `${n} (${e})` : n ?? e;
};

/** The client's decision on an ArtWork version, in the current app's words */
const AW_DECISIONS: Record<string, { kind: Kind; message: string }> = {
  approved: { kind: 'Approved', message: 'Artwork has been approved by the client.' },
  correction_required: { kind: 'Correction Required', message: 'Artwork requires correction.' },
  rejected: { kind: 'Rejected', message: 'Artwork has been rejected by client.' },
};

/** "<supplier> (<WhatsApp name>) wrote on WhatsApp about <RFQ / PO>: "…"" (the current app's words) */
const whatsappReply = (what: string) => (p: Record<string, unknown>): Built => ({
  kind: 'System Notification',
  message: `${text(p.supplierName) ?? 'The supplier'} (${text(p.name) ?? text(p.from) ?? '-'}) wrote on WhatsApp about ${text(p.number) ?? what}: "${typeof p.text === 'string' ? p.text : ''}"`,
  actor: who(p.name, p.supplierName),
});

export const RULES: NotificationRule[] = [
  // The final flow (owner 2026-12-14): a step's Complete raised an IPQC Request → whoever may decide in-process QC there
  // (payload.right, at the document's plant); a WIP Transfer sent → whoever may enter the next step's work there
  {
    event: 'IPQC.raised', to: 'right_holders',
    build: (p) => ({ kind: 'System Notification', message: text(p.message) ?? 'An output batch waits for its in-process QC', actor: null }),
  },
  // First-piece QC (owner 2026-12-20): the operator asked QC to check a step's first piece → whoever may decide it there
  {
    event: 'FirstPiece.requested', to: 'right_holders',
    build: (p) => ({ kind: 'System Notification', message: text(p.message) ?? 'A first piece waits for QC', actor: null }),
  },
  // The operator's phone (owner 2026-12-26): machine broken, plate problem, more material, a first sheet not OK → the
  // supervisors; a first sheet or a finished operation waiting for QC → QC (payload.right, at the job's plant)
  {
    event: 'OPERATOR.told', to: 'right_holders',
    build: (p) => ({ kind: 'System Notification', message: text(p.message) ?? 'An operator told something from the phone', actor: null }),
  },
  // An order put on hold or resumed while its work is under way (owner 2027-01-02) → the floor's supervisors, or whoever
  // works on job work orders (payload.right, at the job's plant)
  {
    event: 'ORDER.held', to: 'right_holders',
    build: (p) => ({ kind: 'System Notification', message: text(p.message) ?? 'An order was put on hold', actor: null }),
  },
  // An approval that waits too long (owner 2027-01-01) → whoever may decide its step, then who sets the rules (payload.right)
  {
    event: 'APPROVAL.waiting', to: 'right_holders',
    build: (p) => ({ kind: 'System Notification', message: text(p.message) ?? 'A document waits for your approval', actor: null }),
  },
  {
    event: 'WTR.sent', to: 'right_holders',
    build: (p) => ({ kind: 'System Notification', message: text(p.message) ?? 'A WIP Transfer waits to be received', actor: null }),
  },
  // Owner 2026-11-23: incoming material promised to this MR's job was taken for a more urgent job (Review › Stock ▸)
  {
    event: 'MR.supply_taken', to: 'document_owner',
    build: (p) => ({ kind: 'System Notification', message: text(p.message) ?? 'Incoming material for this job was taken for another job: it is to be bought again', actor: null }),
  },
  {
    event: 'AW.decision', to: 'artwork_designer',
    build: (p) => {
      const d = AW_DECISIONS[String(p.decision)];
      if (!d) return null;
      const notes = text(p.notes);
      return { kind: d.kind, message: `${d.message}${notes ? ` "${notes}"` : ''}`, actor: who(p.clientName, p.email) ?? 'Client' };
    },
  },
  {
    event: 'PS.view', to: 'step_designer',
    build: (p) => ({ kind: 'System Notification', message: `The vendor has opened/downloaded the file of ${text(p.number) ?? 'the process step'}.`, actor: null }),
  },
  {
    event: 'PS.response', to: 'step_designer',
    build: (p) => ({
      kind: 'System Notification',
      message: `Vendor has replied to ${text(p.number) ?? 'the process step'}: ${p.answer === 'ready' ? 'ready' : 'needs a change'}${text(p.message) ? `, "${text(p.message)}"` : ''}`,
      actor: text(p.email),
    }),
  },
  {
    event: 'RFQ.supplier_quoted', to: 'document_owner',
    build: (p) => ({
      kind: 'System Notification',
      message: `${text(p.supplierName) ?? 'A supplier'} sent quote ${text(p.quoteNumber) ?? ''}${Number(p.revision) > 1 ? ` (revision ${Number(p.revision)})` : ''} for ${text(p.number) ?? 'the RFQ'}`.replace(/\s+/g, ' '),
      actor: who(p.contactName, p.supplierName),
    }),
  },
  {
    event: 'RFQ.supplier_declined', to: 'document_owner',
    build: (p) => ({
      kind: 'System Notification',
      message: `${text(p.supplierName) ?? 'A supplier'} declined to quote for ${text(p.number) ?? 'the RFQ'}${text(p.reason) ? `: ${text(p.reason)}` : ''}`,
      actor: who(p.contactName, p.supplierName),
    }),
  },
  {
    event: 'RFQ.extension_requested', to: 'document_owner',
    build: (p) => ({
      kind: 'System Notification',
      message: `${text(p.supplierName) ?? 'A supplier'} asked to extend the validity of its quotation ${text(p.quoteNumber) ?? ''} for ${text(p.number) ?? 'the RFQ'} from ${text(p.validUntil) ?? '-'} to ${text(p.requestedUntil) ?? '-'}${text(p.reason) ? `: "${text(p.reason)}"` : ''}`.replace(/\s+/g, ' '),
      actor: who(p.contactName, p.supplierName),
    }),
  },
  { event: 'RFQ.whatsapp_reply', to: 'document_owner', build: whatsappReply('the RFQ') },
  { event: 'PO.whatsapp_reply', to: 'po_buyer', build: whatsappReply('the PO') },
];
