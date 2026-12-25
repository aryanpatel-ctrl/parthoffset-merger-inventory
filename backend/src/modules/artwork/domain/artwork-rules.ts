import { DomainError } from '../../../core/domain-error';
import type { ArtworkPage, CorrectionRevision } from '../../../db/schema/artwork';
import { fileOrUrlOf, urlOf } from '../../../common/fields';

/**
 * ArtWork rules (domain: no database), as the current app's ArtWork form, send-link, reminder and client approval
 * have them, with the fixes agreed for the platform: a decision only through a link that may decide, once, on the
 * design that went out last; reminders 1 to 5 in order, only while the client has not decided.
 */
/**
 * The NVZ areas a company starts with (Master › Process Options › NVZ area holds its own; owner 2026-11-21); "No" (none)
 * and "Other" (typed) are the choices around them, never a master's. The data move reads the current app's by them
 */
export const NVZ_AREAS = ['Batch No', 'Side Pesting', 'Bottom Pesting', 'Flap Overseal'] as const;
export const NVZ_NONE = 'No';
export const NVZ_OTHER = 'Other';
export const TOKEN_KINDS = ['client', 'artwork', 'viewer'] as const;
export type TokenKind = (typeof TOKEN_KINDS)[number];
export const DECISIONS = ['approved', 'correction_required', 'rejected'] as const;
export type Decision = (typeof DECISIONS)[number];
export const MAX_REMINDERS = 5;
/** The setting (owner 2026-11-22: the 5 was typed): how many reminders a version sent may get */
export const ARTWORK_MAX_REMINDERS = 'artwork.max_reminders';
/** The prepress team's checks on a design, before it goes to the customer's proof */
export const PREPRESS_CHECKS = {
  dieline: 'Dieline',
  dimensions: 'Dimensions',
  bleed: 'Bleed and safety',
  colours: 'CMYK and special colours',
  resolution: 'Image resolution',
  fonts_barcode: 'Fonts and barcode',
  overprint: 'Overprint and trapping',
} as const;
export type PrepressCheck = keyof typeof PREPRESS_CHECKS;
/** The checks of the list (Master › Process Options › Prepress check; default: the starting ones) not done yet, in words */
export const missingChecks = (done: Record<string, unknown>, checks: readonly { key: string; label: string }[] = Object.entries(PREPRESS_CHECKS).map(([key, label]) => ({ key, label }))) =>
  checks.filter((c) => !done[c.key]).map((c) => c.label);
/** R01, R02 …: an ArtWork version as the screens name it; none before the first */
export const revisionOf = (n: number) => (n > 0 ? `R${String(n).padStart(2, '0')}` : null);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
// The current app's check for a design link: a Google Drive file or folder, or a Google Docs / Sheets / Slides file
const DRIVE = /^https?:\/\/((drive\.google\.com\/(file\/d\/|drive\/folders\/|drive\/u\/\d+\/folders\/|open))|(docs\.google\.com\/(document\/d\/|spreadsheets\/d\/|presentation\/d\/)))/i;

const text = (value: unknown, what: string, max: number): string | null => {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new DomainError(`${what} must be text`, 422);
  const t = value.trim();
  if (t.length > max) throw new DomainError(`${what} is at most ${max} characters`, 422);
  return t || null;
};

/** The NVZ as an ArtWork keeps it: "No" (nvzNone), the master's areas by id, an other one in words ("Other") */
export interface Nvz { nvzNone: boolean; nvzIds: string[]; otherNvz: string | null }

/** Said (No, an area or Other): the design may go out */
export const nvzSaid = (nvz: Nvz): boolean => nvz.nvzNone || nvz.nvzIds.length > 0 || !!nvz.otherNvz;

/** The NVZ in words, as the forms and the client's page show it: ["No"], or the areas' names and then "Other" */
export const nvzWords = (nvz: Nvz, nameOf: (id: string) => string): string[] =>
  (nvz.nvzNone ? [NVZ_NONE] : [...nvz.nvzIds.map(nameOf), ...(nvz.otherNvz ? [NVZ_OTHER] : [])]);

/**
 * The NVZ chosen, as the form's list: "No", areas (by id, or by name in any case) and "Other", at least one, each once.
 * `areas` are those it may name (the master's active ones, and those the ArtWork already has), in the form's order.
 * "No" stands alone; "Other" needs its text, and only then is there one
 */
export const checkNvz = (nvz: unknown, otherNvz: unknown, areas: readonly { id: string; name: string }[]): Nvz => {
  const options = [NVZ_NONE, ...areas.map((a) => a.name), NVZ_OTHER];
  if (!Array.isArray(nvz)) throw new DomainError(`The NVZ is a list of: ${options.join(', ')}`, 422);
  const picked = new Set<string>();
  for (const v of nvz) {
    const t = typeof v === 'string' ? v.trim() : v;
    const hit = typeof t !== 'string' ? undefined
      : t.toLowerCase() === NVZ_NONE.toLowerCase() ? NVZ_NONE : t.toLowerCase() === NVZ_OTHER.toLowerCase() ? NVZ_OTHER
        : areas.find((a) => a.id === t || a.name.toLowerCase() === t.toLowerCase())?.id;
    if (!hit) throw new DomainError(`The NVZ is one or more of: ${options.join(', ')} (not ${String(t)}: an area is added on Master › Process Options › NVZ area)`, 422);
    picked.add(hit);
  }
  if (!picked.size) throw new DomainError('The NVZ is required: choose at least one (No when there is none)', 422);
  if (picked.has(NVZ_NONE) && picked.size > 1) throw new DomainError('NVZ "No" can\'t be chosen with others', 422);
  const other = text(otherNvz, 'Other NVZ', 100);
  if (picked.has(NVZ_OTHER) && !other) throw new DomainError('Say what the other NVZ is (Other NVZ)', 422);
  if (!picked.has(NVZ_OTHER) && other) throw new DomainError('Other NVZ is given only when the NVZ includes Other', 422);
  // The areas in the form's order
  return { nvzNone: picked.has(NVZ_NONE), nvzIds: areas.filter((a) => picked.has(a.id)).map((a) => a.id), otherNvz: other };
};

/** The designers' revisions (date, designer, revision number, reason), checked */
export const checkRevisions = (list: unknown): CorrectionRevision[] => {
  if (!Array.isArray(list)) throw new DomainError('The revisions are a list', 422);
  if (list.length > 100) throw new DomainError('At most 100 revisions', 422);
  return list.map((raw, i) => {
    const r = (raw ?? {}) as Record<string, unknown>;
    const at = `Revision ${i + 1}`;
    const date = typeof r.date === 'string' ? r.date.trim() : '';
    if (!DATE.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw new DomainError(`${at}: the date is a date like 2026-10-30`, 422);
    const designerId = r.designerId === null || r.designerId === undefined || r.designerId === '' ? null : r.designerId;
    if (designerId !== null && (typeof designerId !== 'string' || !UUID.test(designerId))) throw new DomainError(`${at}: not a valid designer id`, 422);
    const revisionNo = r.revisionNo;
    if (!(typeof revisionNo === 'number' && Number.isInteger(revisionNo) && revisionNo >= 0 && revisionNo <= 999)) throw new DomainError(`${at}: the revision number is a whole number from 0`, 422);
    return { date, designerId: designerId === null ? null : (designerId as string).toLowerCase(), revisionNo, reason: text(r.reason, `${at}: the reason`, 500), otherReason: text(r.otherReason, `${at}: the other reason`, 100) };
  });
};

/** The design as it goes out: Google Drive links, page images (each page once), a preview image */
export const checkDesign = (input: { driveLinks?: unknown; pages?: unknown; imageUrl?: unknown }) => {
  const links = input.driveLinks === undefined || input.driveLinks === null ? [] : input.driveLinks;
  if (!Array.isArray(links)) throw new DomainError('The design links are a list', 422);
  const driveLinks = [...new Set(links.map((l, i) => {
    const u = urlOf(l, `Design link ${i + 1}`);
    if (!u) throw new DomainError(`Design link ${i + 1} is empty`, 422);
    if (!DRIVE.test(u)) throw new DomainError(`Design link ${i + 1} is not a Google Drive file or folder link: ${u}`, 422);
    // Lower-case scheme, as the current app sends them
    return u.replace(/^https?:/i, (m) => m.toLowerCase());
  }))];
  if (driveLinks.length > 50) throw new DomainError('At most 50 design links', 422);
  const rawPages = input.pages === undefined || input.pages === null ? [] : input.pages;
  if (!Array.isArray(rawPages)) throw new DomainError('The pages are a list', 422);
  if (rawPages.length > 200) throw new DomainError('At most 200 pages', 422);
  const seen = new Set<number>();
  const pages: ArtworkPage[] = rawPages.map((raw, i) => {
    const p = (raw ?? {}) as Record<string, unknown>;
    const pageNumber = p.pageNumber;
    if (!(typeof pageNumber === 'number' && Number.isInteger(pageNumber) && pageNumber > 0)) throw new DomainError(`Page ${i + 1}: the page number is a whole number from 1`, 422);
    if (seen.has(pageNumber)) throw new DomainError(`Page ${pageNumber} is given twice`, 422);
    seen.add(pageNumber);
    const imageUrl = fileOrUrlOf(p.imageUrl, `Page ${pageNumber}'s image`);
    if (!imageUrl) throw new DomainError(`Page ${pageNumber} needs its image`, 422);
    return { pageNumber, imageUrl };
  }).sort((a, b) => a.pageNumber - b.pageNumber);
  return { driveLinks, pages, imageUrl: fileOrUrlOf(input.imageUrl, 'The design image') };
};

export const hasDesign = (d: { driveLinks: string[]; pages: ArtworkPage[]; imageUrl: string | null }) => d.driveLinks.length > 0 || d.pages.length > 0 || !!d.imageUrl;

/**
 * Who a link goes to: the client's own email (client), the typed artwork email when it is another (artwork), and the
 * viewers who are neither (viewer: sees, never decides). Each email once. Someone must be able to decide.
 */
export const recipientsOf = ({ clientEmail, artworkEmail, viewerEmails }: { clientEmail: string | null; artworkEmail: string | null; viewerEmails: string[] }) => {
  const list: { email: string; kind: TokenKind }[] = [];
  const add = (e: string | null, kind: TokenKind) => {
    const v = e?.trim().toLowerCase();
    if (v && !list.some((r) => r.email === v)) list.push({ email: v, kind });
  };
  add(clientEmail, 'client');
  add(artworkEmail, 'artwork');
  for (const v of viewerEmails) add(v, 'viewer');
  if (!list.some((r) => r.kind !== 'viewer')) throw new DomainError('Nobody can approve it: the client has no email and no artwork email is given', 422);
  if (list.length > 20) throw new DomainError('At most 20 recipients', 422);
  return list;
};

/** The version a new entry goes out as: 1 first; the next once the latest entry has a decision; else the same one */
export const nextVersion = (latest: { versionNumber: number; decided: boolean } | null): number => {
  if (!latest) return 1;
  return latest.decided ? latest.versionNumber + 1 : latest.versionNumber;
};

/** The decision a client sends, in the current app's words or ours */
export const decisionOf = (value: unknown): Decision => {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (['approve', 'approved'].includes(v)) return 'approved';
  if (['need correction', 'needs correction', 'correction', 'correction_required'].includes(v)) return 'correction_required';
  if (['reject', 'rejected'].includes(v)) return 'rejected';
  throw new DomainError('The decision is Approve, Need Correction or Reject', 422);
};

export interface LinkState {
  kind: TokenKind;
  revokedReason: string | null;
  /** null: never expires (artwork.link_valid_days 0, as the current app's links) */
  expiresAt: Date | null;
  /** The link's entry is the latest one of the ArtWork, and that entry has no decision yet */
  latest: boolean;
  decided: boolean;
}

const REVOKED: Record<string, string> = {
  withdrawn: 'This link was withdrawn: a new one will be sent',
  replaced: 'This link was replaced by the one in the latest reminder: use that one',
  cancelled: 'This ArtWork was cancelled',
};

/** A link may be opened: not withdrawn, replaced or cancelled, and not expired (one with no end date never expires) */
export const checkOpen = (link: Pick<LinkState, 'revokedReason' | 'expiresAt'>, now: Date) => {
  if (link.revokedReason) throw new DomainError(REVOKED[link.revokedReason] || 'This link is no longer active', 403);
  if (link.expiresAt && link.expiresAt.getTime() <= now.getTime()) throw new DomainError('This approval link has expired: ask for a new one', 403);
};

/** Until when a link sent now works: the setting's days (artwork.link_valid_days); 0 (the default): it never expires */
export const linkExpiry = (days: number | null | undefined, now: Date = new Date()): Date | null =>
  (typeof days === 'number' && days > 0 ? new Date(now.getTime() + days * 864e5) : null);

/**
 * The kind of device a browser is (its User-Agent), as the current app tells them: a link that may still decide is
 * held by one phone or tablet and one computer
 */
export type DeviceKind = 'mobile' | 'desktop';
export const deviceKindOf = (userAgent: unknown): DeviceKind =>
  (/mobile|android|iphone|ipad|ipod|blackberry|iemobile|opera mini|tablet/i.test(String(userAgent ?? '')) ? 'mobile' : 'desktop');

/** Whether the link may decide now, else why not (null: it may) */
export const whyNotDecide = (link: LinkState): string | null => {
  if (link.kind === 'viewer') return 'Viewers can see the design but not decide on it';
  if (!link.latest) return 'This link is no longer active: a newer one has been sent for this ArtWork';
  if (link.decided) return 'This version has already been decided';
  return null;
};

/**
 * The marks on the design a decision keeps, in all (each page's marks as a picture; the page sends them at most 1600 px
 * and JPEG 0.75, tens of KB a page): the request itself stops at the server's body limit (BODY_LIMIT, 1 MB)
 */
export const MAX_MARKS_BYTES = 1_000_000;

/** The client's feedback: notes, name, marks on the design (drawing data, one per page), one attachment (a link) */
export const checkFeedback = (input: { notes?: unknown; clientName?: unknown; annotations?: unknown; attachmentUrl?: unknown; clientAttachments?: unknown }) => {
  const annotations = input.annotations === undefined || input.annotations === null ? [] : input.annotations;
  if (!Array.isArray(annotations)) throw new DomainError('The marks on the design (annotations) are a list', 422);
  if (annotations.length > 200) throw new DomainError('At most 200 marks on the design', 422);
  if (JSON.stringify(annotations).length > MAX_MARKS_BYTES) throw new DomainError('The marks on the design are too large (1 MB at most)', 422);
  let attachments: unknown[] = [];
  if (input.clientAttachments !== undefined && input.clientAttachments !== null) {
    if (!Array.isArray(input.clientAttachments)) throw new DomainError('The attachments are a list', 422);
    attachments = input.clientAttachments;
  }
  if (input.attachmentUrl !== undefined && input.attachmentUrl !== null && input.attachmentUrl !== '') attachments = [input.attachmentUrl, ...attachments];
  if (attachments.length > 1) throw new DomainError('Only one file can be attached', 422);
  return {
    notes: text(input.notes, 'Notes', 500),
    clientName: text(input.clientName, 'Your name', 100),
    annotations,
    attachmentUrl: attachments.length ? urlOf(attachments[0], 'The attachment') : null,
  };
};

/** The most marked pages one decision keeps, and each page's size (a JPEG of the design with the marks on it) */
export const MAX_MARKED_PAGES = 10;
export const MAX_MARKED_PAGE_BYTES = 1024 * 1024;

/**
 * The client's marked pages (the old team's annotatedImages: each page of the design with the marks stamped on it, a
 * JPEG or PNG data URL): kept only when there are marks; each checked by its own bytes, never by what it says it is
 */
export const checkMarkedPages = (pages: unknown, marks: number): { ext: '.jpg' | '.png'; content: Buffer }[] => {
  if (pages === undefined || pages === null || !marks) return [];
  if (!Array.isArray(pages)) throw new DomainError('The marked pages are a list', 422);
  const kept = pages.filter((p) => p !== null && p !== undefined && p !== '');
  if (kept.length > MAX_MARKED_PAGES) throw new DomainError(`At most ${MAX_MARKED_PAGES} marked pages`, 422);
  return kept.map((p, i) => {
    const m = typeof p === 'string' ? /^data:image\/(jpeg|jpg|png);base64,([A-Za-z0-9+/=\s]+)$/.exec(p) : null;
    if (!m) throw new DomainError(`Marked page ${i + 1} is not a JPEG or PNG image`, 422);
    const content = Buffer.from(m[2], 'base64');
    const jpeg = content.length > 3 && content[0] === 0xff && content[1] === 0xd8 && content[2] === 0xff;
    const png = content.length > 8 && content.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    if (!jpeg && !png) throw new DomainError(`Marked page ${i + 1} is not a JPEG or PNG image`, 422);
    if (content.length > MAX_MARKED_PAGE_BYTES) throw new DomainError(`Marked page ${i + 1} is larger than 1 MB`, 422);
    return { ext: jpeg ? '.jpg' : '.png', content };
  });
};

/** Reminder n may go now: 1 to the most (the setting, 5 to start), each once, in order */
export const checkReminder = (n: unknown, sent: number[], most: number = MAX_REMINDERS): number => {
  if (!(typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= most)) throw new DomainError(`The reminder is a number from 1 to ${most}`, 422);
  if (sent.includes(n)) throw new DomainError(`Reminder ${n} has already been sent`, 409);
  const missing = Array.from({ length: n - 1 }, (_, i) => i + 1).find((i) => !sent.includes(i));
  if (missing) throw new DomainError(`Reminder ${n} can't be sent before Reminder ${missing}`, 409);
  return n;
};

/**
 * What the sender is told after a link or reminder: the emails go out after the save (queued), and with email off on
 * this server nothing goes at all, so the reply says so and never "sent" (the links still work, given another way)
 */
export const mailWords = (what: string, links: { email: string }[], emailOff: string | null): string => {
  const to = [...new Set(links.map((l) => l.email))];
  if (emailOff) return `${what} made, but no email was sent: ${emailOff}. Give the client the link another way`;
  return to.length ? `${what} email queued to ${to.join(', ')}` : `${what} made: no one to email`;
};

/** A repeat order's spec, as compared with the one its earlier approved design was made for (the SOB and the order) */
export interface RepeatSpec {
  sizeInMm: string | null; boxStyleId: string | null; boardDirection: string | null; processSide: string | null;
  front: RepeatSide; back: RepeatSide;
  dieCut: boolean; emboss: boolean; embossTypeIds: string[]; dieCutEmboss: boolean; windowPesting: boolean;
  cutting: boolean; folding: boolean; bindingIds: string[]; pestingId: string | null; backToBackPesting: boolean; otherOperations: string[];
  paperTypeId: string | null; gsm: number | null;
}
export interface RepeatSide {
  colors: { c: boolean; m: boolean; y: boolean; k: boolean; pantone: boolean }; pantoneInkIds: string[]; coatingIds: string[]; laminationIds: string[];
  foils: boolean; foilsDetails: string[]; spotUv: boolean; pages: string | null;
}

const sameList = (a: readonly unknown[] | null | undefined, b: readonly unknown[] | null | undefined) => {
  const x = [...(a ?? [])].map(String).sort();
  const y = [...(b ?? [])].map(String).sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
};
const said = (v: unknown) => (v === null || v === undefined || v === '' ? 'none' : String(v));
const colourWords = (c: RepeatSide['colors']) => (['c', 'm', 'y', 'k', 'pantone'] as const).filter((k) => c?.[k]).map((k) => (k === 'pantone' ? 'Pantone' : k.toUpperCase())).join('') || 'none';
const onOff = (v: boolean) => (v ? 'yes' : 'no');

/**
 * Rev3 §01 (repeat order): what changed since the approved design, in words. `design`: what the artwork itself
 * depends on (the size, the sides and each side's printing, the box style and the die, emboss and window), so the
 * earlier approval can't be used again; `other`: changed, but the same design still fits (shown and kept with the
 * confirmation). Names of the masters by id come from `nameOf`
 */
export const repeatChanges = (was: RepeatSpec, now: RepeatSpec, nameOf: (id: string | null) => string = said): { design: string[]; other: string[] } => {
  const design: string[] = [];
  const other: string[] = [];
  const scalar = (to: string[], what: string, a: unknown, b: unknown, words: (v: unknown) => string = said) => {
    if (said(a).trim().toLowerCase() !== said(b).trim().toLowerCase()) to.push(`${what}: ${words(a)} → ${words(b)}`);
  };
  const list = (to: string[], what: string, a: readonly unknown[], b: readonly unknown[], byName = true) => {
    if (!sameList(a, b)) to.push(`${what}: ${(a ?? []).map((x) => (byName ? nameOf(String(x)) : String(x))).join(', ') || 'none'} → ${(b ?? []).map((x) => (byName ? nameOf(String(x)) : String(x))).join(', ') || 'none'}`);
  };
  const flag = (to: string[], what: string, a: boolean, b: boolean) => { if (!!a !== !!b) to.push(`${what}: ${onOff(!!a)} → ${onOff(!!b)}`); };
  scalar(design, 'Size', was.sizeInMm, now.sizeInMm);
  scalar(design, 'Sides printed', was.processSide, now.processSide);
  for (const side of ['front', 'back'] as const) {
    const a = was[side];
    const b = now[side];
    const Side = side === 'front' ? 'Front' : 'Back';
    if (colourWords(a.colors) !== colourWords(b.colors)) design.push(`${Side} colours: ${colourWords(a.colors)} → ${colourWords(b.colors)}`);
    list(design, `${Side} Pantone inks`, a.pantoneInkIds, b.pantoneInkIds);
    list(design, `${Side} coatings`, a.coatingIds, b.coatingIds);
    list(design, `${Side} laminations`, a.laminationIds, b.laminationIds);
    flag(design, `${Side} foil`, a.foils, b.foils);
    list(design, `${Side} foils`, a.foilsDetails, b.foilsDetails, false);
    flag(design, `${Side} spot UV`, a.spotUv, b.spotUv);
    scalar(design, `${Side} pages`, a.pages, b.pages);
  }
  scalar(design, 'Box style', was.boxStyleId, now.boxStyleId, (v) => nameOf(v as string | null));
  flag(design, 'Die cut', was.dieCut, now.dieCut);
  flag(design, 'Emboss', was.emboss, now.emboss);
  list(design, 'Emboss types', was.embossTypeIds, now.embossTypeIds);
  flag(design, 'Die cut emboss', was.dieCutEmboss, now.dieCutEmboss);
  flag(design, 'Window pasting', was.windowPesting, now.windowPesting);
  scalar(other, 'Grain', was.boardDirection, now.boardDirection);
  scalar(other, 'Paper type', was.paperTypeId, now.paperTypeId, (v) => nameOf(v as string | null));
  scalar(other, 'GSM', was.gsm, now.gsm);
  flag(other, 'Cutting', was.cutting, now.cutting);
  flag(other, 'Folding', was.folding, now.folding);
  list(other, 'Binding', was.bindingIds, now.bindingIds);
  scalar(other, 'Pasting', was.pestingId, now.pestingId, (v) => nameOf(v as string | null));
  flag(other, 'Back to back pasting', was.backToBackPesting, now.backToBackPesting);
  list(other, 'Other operations', was.otherOperations, now.otherOperations, false);
  return { design, other };
};

/** A change request's causes, in words (Rev3 §10: the client replaces the proof, we correct it, the spec changed) */
export const CHANGE_CAUSES = { client: 'Client change', ours: 'Our correction', spec: 'Spec change' } as const;
export type ChangeCause = keyof typeof CHANGE_CAUSES;
export const changeCauseOf = (v: unknown): ChangeCause => {
  if (typeof v === 'string' && v in CHANGE_CAUSES) return v as ChangeCause;
  throw new DomainError(`The cause is one of: ${Object.values(CHANGE_CAUSES).join(', ')}`, 422);
};
/** A change request's words: why (raised, rejected) and what happens to the old output (verified), 5 to 500 characters */
export const changeTextOf = (v: unknown, what: string): string => {
  const text = typeof v === 'string' ? v.trim() : '';
  if (text.length < 5) throw new DomainError(`Say ${what} (at least 5 characters)`, 422);
  if (text.length > 500) throw new DomainError(`${what[0].toUpperCase()}${what.slice(1)} is at most 500 characters`, 422);
  return text;
};
/** A change request's number on its ArtWork: A-181 / CR1 */
export const changeLabel = (artwork: string, n: number) => `${artwork} / CR${n}`;
