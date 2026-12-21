import type { ArtworkService } from '../../../modules/artwork/artwork.service';
import { recordStatus } from '../orders-shared';
import type { oldSob } from '../sales/sales-shapes';
import { versionOf } from '../../compat-version';
import { uploadPathOf } from '../../admin/compat-upload.controller';

/**
 * ArtWork in the current app's shapes (main:backend/modules/production/models/artWork.model.js): pure, no database. The
 * platform's ArtWork (ArtworkService.get) with its SOB as the current app's SalesOrderBooking document (sales-shapes.ts)
 * becomes the current ArtWork: its number (artWorkNo), the order's figures and masters as it copies them, the latest
 * sent entry as sendForApproval, the designers' revisions as correctionInformation, every entry as versions. Ids stay
 * UUIDs here: the controller answers through mongoIds.
 */

export type PlatformArtwork = Awaited<ReturnType<ArtworkService['get']>>;
type SobDoc = ReturnType<typeof oldSob>;
type Entry = PlatformArtwork['versions'][number];

/** The client's decision in the current app's words (versions[].clientDecision) */
export const decisionWord = (d: string | null | undefined): string => (d === 'approved' ? 'Approve' : d === 'correction_required' ? 'Need Correction' : d === 'rejected' ? 'Reject' : 'Pending');

/** The current app's artWorkStatus: the same codes (pending, approval_pending, approved, correction_required, rejected); cancelled */
export const artworkStatusCode = (s: string): string => s;

/** The same moment (the links sent with an entry are written in its own transaction: the same time as it) */
const sameTime = (a: Date | string | null | undefined, b: Date | string | null | undefined) => !!a && !!b && new Date(a).getTime() === new Date(b).getTime();

/**
 * An entry's links as the current app's approvalTokens: one per email (a link replaced by an older reminder shows
 * once, as its latest); one added by a reminder is marked isReminderOnly, as the current app's. initialViewerEmails:
 * the viewers it went out to
 */
const linksOf = (v: Entry) => {
  const latest = new Map<string, Entry['links'][number]>();
  for (const l of v.links) latest.set(l.email.toLowerCase(), l);
  const sentWith = v.links.filter((l) => sameTime(l.createdAt, v.createdAt));
  // Links moved from the current app keep no such time: all of them count as sent with it
  const initial = new Set((sentWith.length ? sentWith : v.links).map((l) => l.email.toLowerCase()));
  const tokens = [...latest.values()].map((l) => ({
    recipientType: l.kind, recipientEmail: l.email, expiresAt: l.expiresAt, opened: l.opened, revokedAt: l.revokedAt, isReminderOnly: !initial.has(l.email.toLowerCase()),
  }));
  return { tokens, initialViewerEmails: tokens.filter((t) => t.recipientType === 'viewer' && !t.isReminderOnly).map((t) => t.recipientEmail) };
};

const entryOf = (v: Entry) => ({
  _id: v.id,
  id: v.id,
  versionNumber: v.versionNumber,
  entryNo: v.entryNo,
  kind: v.kind,
  artworkImage: v.imageUrl ?? '',
  googleDriveLink: v.driveLinks[0] ?? '',
  googleDriveLinks: v.driveLinks,
  artworkPages: v.pages,
  designerName: v.designerId,
  sentAt: v.createdAt,
  clientDecision: decisionWord(v.decision?.decision),
  clientNotes: v.decision?.notes ?? '',
  clientAnnotations: v.decision?.annotations ?? [],
  // The client's marked pages (the design with their marks stamped on it), kept as the ArtWork's files
  clientMarkedPages: (v.decision?.markedFileIds ?? []).map(uploadPathOf),
  clientAttachments: v.decision?.attachmentUrl ? [v.decision.attachmentUrl] : [],
  isAttachmentRequired: v.attachmentRequired,
  clientName: v.decision?.clientName ?? '',
  decisionAt: v.decision?.decidedAt ?? null,
  approvalTokens: linksOf(v).tokens,
  initialViewerEmails: linksOf(v).initialViewerEmails,
});

/** The current app's ArtWork document */
export const oldArtwork = (a: PlatformArtwork, sob: SobDoc | null) => {
  const sent = [...a.versions].reverse().find((v) => v.kind === 'sent') ?? null;
  const latest = a.versions.at(-1) ?? null;
  const internal = !!latest && latest.kind === 'internal' && a.status === 'approved';
  // Sent back with Need Correction or Reject: the form's Drive link box starts empty for the next version (as the
  // current app cleared sendForApproval's links on that decision)
  const sentBack = !!sent && ['correction_required', 'rejected'].includes(sent.decision?.decision ?? '');
  // Approved by us: the Date & Time typed for it (approvedAt), else when it was recorded
  const internalAt = internal ? a.approvedAt ?? latest?.createdAt ?? null : null;
  const revisions = (a.correctionRevisions ?? []) as { date: string; designerId: string | null; revisionNo: number; reason: string | null; otherReason: string | null }[];
  return {
    _id: a.id,
    id: a.id,
    artWorkNo: a.number,
    sobNo: sob?.sobNo ?? a.sob.number,
    date: sob?.date ?? null,
    orderMode: sob?.orderMode ?? null,
    poNo: a.order.poNo ?? '',
    poDate: sob?.poDate ?? null,
    client: sob?.client ?? a.order.clientId,
    product: sob?.product ?? a.order.productId,
    category: sob?.category ?? null,
    paperType: sob?.paperType ?? null,
    gsm: a.order.gsm,
    totalQuantity: a.order.quantity,
    artWork: a.order.artworkKind,
    artWorkNumber: a.order.artworkNumber ?? '',
    clientArtWorkNumber: a.clientArtworkNumber ?? '',
    batches: sob?.batches ?? [],
    sendForApproval: {
      status: sent ? 'yes' : internal ? 'no' : '',
      email: a.artworkEmail ?? '',
      viewerEmails: a.viewerEmails ?? [],
      designerName: a.designerId,
      dateAndTime: internalAt ?? sent?.createdAt ?? null,
      date: internalAt ?? sent?.createdAt ?? null,
      googleDriveLink: sentBack ? '' : sent?.driveLinks[0] ?? '',
      googleDriveLinks: sentBack ? [] : sent?.driveLinks ?? [],
      artworkPages: sent?.pages ?? [],
      isAttachmentRequired: sent?.attachmentRequired ?? false,
    },
    correctionInformation: {
      correctionRequire: revisions.length ? 'yes' : 'no',
      information: revisions.map((r) => ({ date: r.date, designerName: r.designerId, revisionNo: r.revisionNo, reason: r.reason ?? '', otherReason: r.otherReason ?? '' })),
      markAsFinalRevision: internal,
      receivedApprovalDate: a.approvedAt,
    },
    extraNotes: a.extraNotes ?? '',
    comment: a.comment ?? '',
    artWorkStatus: artworkStatusCode(a.status),
    nvz: a.nvz,
    otherNvz: a.otherNvz ?? '',
    artworkImage: latest?.imageUrl ?? '',
    versions: a.versions.map(entryOf),
    currentVersion: a.currentVersion,
    nextReminder: a.nextReminder,
    maxReminders: a.maxReminders,
    reminders: a.versions.flatMap((v) => v.reminders.map((r) => ({ reminderNumber: r.reminderNo, versionNumber: v.versionNumber, status: 'Sent', sentAt: r.sentAt, sentBy: r.sentBy, recipients: r.recipients }))),
    salesOrderBookingId: sob ?? { _id: a.sob.id, sobNo: a.sob.number },
    isApprovalCancelled: false,
    status: recordStatus(a.status),
    cancelReason: a.cancelReason ?? undefined,
    plantId: a.plantId,
    createdBy: a.createdBy,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    // Its version (the current app's __v), sent back by the form on save
    __v: versionOf(a.updatedAt as Date | string | null),
  };
};

/** The platform's public page data (ArtworkApprovalService.view / decide) */
export interface PublicPage {
  number: string; status: string; artworkNumber: string | null; clientArtworkNumber: string | null; clientName: string; productName: string; quantity: number; gsm: number;
  sizeInMm: string | null; nvz: string[]; otherNvz: string | null; foilTypes?: string[];
  link: { kind: string; email: string; version: number; entryNo: number; viewer: boolean; latest: boolean; canDecide: boolean; whyNot: string | null; expiresAt: Date | string | null };
  design: { version: number; driveLinks: string[]; pages: { pageNumber: number; imageUrl: string }[]; imageUrl: string | null; attachmentRequired: boolean; sentAt: Date | string };
  decision: { decision: string; clientName: string | null; notes: string | null; annotations: unknown[]; attachmentUrl: string | null; decidedAt: Date | string } | null;
  versions: {
    id?: string; version: number; entryNo: number; kind: string; sentAt: Date | string; decision: string | null; decidedAt: Date | string | null; clientName: string | null; notes: string | null;
    driveLinks?: string[]; pages?: { pageNumber: number; imageUrl: string }[]; imageUrl?: string | null; attachmentRequired?: boolean; annotations?: unknown[]; attachmentUrl?: string | null;
  }[];
}

/**
 * The client's approval page as the current app's GET /api/public/art-work/approval/:id answers it (ArtWorkApprovalPage):
 * its versions, each with its design and the marks on it (the link's own entry carries the link's token as
 * approvalToken, so the page opens it; each entry's _id is its own id, the one the ArtWork form's View names),
 * currentVersion, the order's names; isReadOnlyLink for a viewer or a link that can no longer decide
 */
export const oldPublicPage = (artworkId: string, p: PublicPage, token: string) => ({
  _id: artworkId,
  id: artworkId,
  artWorkNo: p.number,
  artWorkNumber: p.artworkNumber ?? '',
  clientArtWorkNumber: p.clientArtworkNumber ?? '',
  artWorkStatus: p.status,
  client: { clientName: p.clientName, name: p.clientName },
  clientName: p.clientName,
  product: { productName: p.productName, name: p.productName },
  productName: p.productName,
  totalQuantity: p.quantity,
  gsm: p.gsm,
  size: p.sizeInMm ?? '',
  nvz: p.nvz,
  otherNvz: p.otherNvz ?? '',
  // The Foil type master's names, for the page's foil words (it has no sign-in to read the master)
  foilTypeNames: p.foilTypes ?? [],
  currentVersion: p.link.version,
  googleDriveLink: p.design.driveLinks[0] ?? '',
  googleDriveLinks: p.design.driveLinks,
  artworkImage: p.design.imageUrl ?? '',
  isReadOnlyLink: p.link.viewer || !p.link.canDecide,
  readOnlyReason: p.link.whyNot,
  versions: p.versions.map((v) => {
    const own = v.entryNo === p.link.entryNo;
    const annotations = (own ? p.decision?.annotations : v.annotations) ?? [];
    const attachmentUrl = (own ? p.decision?.attachmentUrl : v.attachmentUrl) ?? null;
    const driveLinks = (own ? p.design.driveLinks : v.driveLinks) ?? [];
    return {
      // The entry's own id (the answer turns it into the screens' 24-hex id, as the form's versions have it)
      _id: v.id ?? `${artworkId}-${v.entryNo}`,
      versionNumber: v.version,
      entryNo: v.entryNo,
      sentAt: v.sentAt,
      clientDecision: decisionWord(own && p.decision ? p.decision.decision : v.decision),
      clientNotes: (own ? p.decision?.notes : v.notes) ?? '',
      clientName: (own ? p.decision?.clientName : v.clientName) ?? '',
      decisionAt: v.decidedAt,
      googleDriveLink: driveLinks[0] ?? '',
      googleDriveLinks: driveLinks,
      artworkPages: (own ? p.design.pages : v.pages) ?? [],
      artworkImage: (own ? p.design.imageUrl : v.imageUrl) ?? '',
      isAttachmentRequired: (own ? p.design.attachmentRequired : v.attachmentRequired) ?? false,
      clientAnnotations: annotations,
      clientAttachments: attachmentUrl ? [attachmentUrl] : [],
      ...(own ? { approvalToken: token } : {}),
    };
  }),
});
