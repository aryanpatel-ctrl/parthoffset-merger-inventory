import { pushTo } from '../../common/collections';
import { processStepReviews, processStepRounds, processSteps } from '../../db/schema';
import type { CorrectionRevision } from '../../db/schema/artwork';
import type { DrawingType, ExtraCoatingPlates, ExtraPlate, FoilSide, PlateColour, RoundSnapshot, StepDetails, StepMode } from '../../db/schema/process-steps';
import { CLOSED_STATUSES, StepKind } from '../../modules/process-steps/domain/process-step-rules';
import { Doc, dateOf, localDay, num, refId, text } from '../core';
import { Move, Step } from '../context';
import { supplierOfVendor } from './items-suppliers';

/** The platform's process step document type and the flow relation Job Sheet → step (process-steps.service.ts) */
export const PS = 'PS';
export const PROCESSED_AS = 'processed_as';

/**
 * The current app's five Process Approval collections, each a kind of the one platform document (rule
 * process_steps.kinds): its own status field, and its model name in the audit log
 */
export const STEP_SOURCES: { collection: string; kind: StepKind; statusField: string; module: string }[] = [
  { collection: 'printingplates', kind: 'printing_plate', statusField: 'printingPlateStatus', module: 'PrintingPlate' },
  { collection: 'coatingplates', kind: 'coating_plate', statusField: 'coatingPlateStatus', module: 'CoatingPlate' },
  { collection: 'diedrawings', kind: 'die_drawing', statusField: 'dieDrawingStatus', module: 'DieDrawing' },
  { collection: 'foils', kind: 'foils', statusField: 'foilsStatus', module: 'Foils' },
  { collection: 'embosses', kind: 'emboss', statusField: 'embossStatus', module: 'Emboss' },
];

const low = (v: unknown) => String(v ?? '').trim().toLowerCase();
const HEX24 = /^[0-9a-f]{24}$/i;

/** The vendor flow's words (plateStatus) → the platform's statuses (rule process_steps.status) */
export const PLATE_STATUS: Record<string, string> = {
  'not sent': 'pending', '': 'pending', 'sent to vendor': 'sent', viewed: 'viewed', 'vendor response received': 'responded',
  'need corrections': 'correction_required', rejected: 'rejected', approved: 'approved',
};
/** The designer's words: only a die drawing has them */
const DESIGNER_ONLY = ['correction_required', 'rejected', 'approved'];
/** A send in the current app's log (the count it shows as Sent n) */
export const isSendLog = (l: Doc) => !!l?.action && (/sent\s+to\s+vendor/i.test(String(l.action)) || /^Sent\s+\d+$/i.test(String(l.action)));
const DESIGNER_DECISION: Record<string, 'approved' | 'correction_required' | 'rejected'> = { approved: 'approved', 'need corrections': 'correction_required', rejected: 'rejected' };

/**
 * A record's platform status (rule process_steps.status): status 2 (deleted) and 3 (cancelled) are cancelled; an active
 * one by its kind's own status and the vendor flow's (plateStatus). Null (and a stop) when no rule covers them
 */
export const stepStatusOf = (m: Move, kind: StepKind, d: Doc, statusField: string, what: string): string | null => {
  if (d.status === 2 || d.status === 3) return 'cancelled';
  // No record status kept (undefined): active, as the current app's lists show it (lead decision 2026-11-03)
  if (d.status !== 1 && d.status !== undefined && d.status !== null) { m.problems.stop('process_steps.status', `${what}: record status ${JSON.stringify(d.status)} (only 1 active, 2 deleted, 3 cancelled are known)`); return null; }
  const own = low(d[statusField]);
  const plate = low(d.plateStatus);
  const flow = PLATE_STATUS[plate];
  const fromFlow = (allowDesigner: boolean): string | null => {
    if (flow === undefined || (!allowDesigner && DESIGNER_ONLY.includes(flow))) {
      m.problems.stop('process_steps.status', `${what}: plate status "${d.plateStatus}" with ${statusField} "${d[statusField] ?? ''}" (no rule maps it${DESIGNER_ONLY.includes(flow ?? '') ? ': only a die drawing is decided by the designer' : ''})`);
      return null;
    }
    return flow;
  };
  switch (kind) {
    case 'printing_plate':
    case 'coating_plate':
      if (['complete', 'done'].includes(own)) return 'done';
      if (own === '' || own === 'pending' || own === 'sent' || /^sent \d+$/.test(own)) return fromFlow(false);
      break;
    case 'die_drawing':
      if (['complete', 'done'].includes(own)) return plate === 'approved' ? 'approved' : 'done';
      if (own === '' || own === 'pending') return fromFlow(true);
      break;
    case 'foils':
    case 'emboss':
      if (['complete', 'completed', 'complete_child', 'sent', 'sent_child'].includes(own)) return 'done';
      if (own === 'draft' || own === 'draft_child') return flow === 'pending' ? 'draft' : fromFlow(false);
      if (own === '' || own === 'pending') return fromFlow(false);
      break;
  }
  m.problems.stop('process_steps.status', `${what}: ${statusField} "${d[statusField]}" (no rule maps it)`);
  return null;
};

/** The users by name (and user name), for the fields that keep a designer's name as text */
const usersByName = new WeakMap<Move, Map<string, string[]>>();
const nameIndex = (m: Move) => {
  let idx = usersByName.get(m);
  if (!idx) {
    idx = new Map();
    for (const u of m.src.all('users')) {
      for (const k of new Set([low(u.name), low(u.userName)].filter(Boolean))) idx.set(k, [...(idx.get(k) ?? []), String(u._id)]);
    }
    usersByName.set(m, idx);
  }
  return idx;
};

/**
 * A designer kept as a user id or as a name (rule process_steps.designer): an id is the moved user (one the current
 * app no longer has stops, as every who-did-what); a name is the one user of that name or user name (case aside);
 * none or several: no designer, said in the report
 */
export const designerOf = (m: Move, v: unknown, what: string, notes: string[]): string | null => {
  const id = refId(v);
  if (!id) return null;
  if (HEX24.test(id)) return m.user(id, what);
  const found = [...new Set(nameIndex(m).get(low(id)) ?? [])];
  if (found.length === 1) return m.id('users', found[0]);
  notes.push(`${what}: designer "${id}" is ${found.length ? 'the name of several users' : 'not a user'}: moved without a designer`);
  return null;
};

/** The current app's machines (not deleted) of this name or identifier, case and spaces aside */
export const machinesNamed = (m: Move, name: string) => m.src.all('machines').filter((x) => x.status !== 2 && (low(x.machineName) === low(name) || low(x.machineIdentifier) === low(name)));

/** A machine kept by its name (rule process_steps.machine): the one machine of that name or identifier; else none, said */
export const machineOf = (m: Move, v: unknown, what: string, notes: string[]): string | null => {
  const name = text(v);
  if (!name) return null;
  const found = machinesNamed(m, name);
  if (found.length === 1) return m.id('machines', found[0]._id);
  notes.push(`${what}: machine "${name}" is ${found.length ? 'the name of several machines' : 'not in the Machine master'}: moved without a machine`);
  return null;
};

/** The step's vendor (rule process_steps.vendor): a Vendor by id, or by its name (one vendor); else the move stops */
const vendorOf = (m: Move, v: unknown, what: string): string | null => {
  const id = refId(v);
  if (!id) return null;
  if (HEX24.test(id)) return supplierOfVendor(m, id, what);
  const found = m.src.all('vendors').filter((x) => low(x.vendorName) === low(id));
  if (found.length === 1) return supplierOfVendor(m, found[0]._id, what);
  m.problems.stop('process_steps.vendor', `${what}: vendor "${id}" is ${found.length ? 'the name of several vendors' : 'not a vendor id or name'}`);
  return null;
};
const vendorField = (kind: StepKind, d: Doc) => (kind === 'emboss' ? d.vendorId ?? d.vendorName : d.vendorName);

/** The vendor's name on a round (the name it went to) */
const vendorName = (m: Move, v: unknown): string | null => {
  const id = refId(v);
  if (!id) return null;
  const vendor = HEX24.test(id) ? m.src.byId('vendors', id) : m.src.all('vendors').find((x) => low(x.vendorName) === low(id));
  return text(vendor?.vendorName);
};

const countOf = (m: Move, v: unknown, what: string, min = 0): number | null => {
  const n = v === null || v === undefined || v === '' ? 0 : Number(v);
  if (!(Number.isInteger(n) && n >= min && n <= 99)) { m.problems.stop('process_steps.details', `${what} is ${JSON.stringify(v)}: the platform keeps a whole number from ${min} to 99`); return null; }
  return n;
};
const bounded = (m: Move, v: unknown, max: number, what: string): string | null => {
  const t = text(v);
  if (t && t.length > max) { m.problems.stop('process_steps.details', `${what} is ${t.length} characters: the platform keeps at most ${max}`); return null; }
  return t;
};
const COLOURS: PlateColour[] = ['c', 'm', 'y', 'k', 'pantone'];
const reasonOf = (colourReason: unknown, d: Doc) => text(colourReason) ?? (low(d.extraPlateReason) === 'other' ? text(d.otherReason) : text(d.extraPlateReason)) ?? text(d.otherReason);
const dayOf = (m: Move, ...vs: unknown[]) => localDay(vs.map(dateOf).find((x) => x) ?? m.cfg.goLive, m.cfg.timeZone) as string;

/**
 * Extra printing plates (rule process_steps.extra_plates): one per side and colour ticked on each extra entry, with its
 * own reason (else the record's reason; none stops), its detail, date and designer; a record from before the entries
 * (extraPlate with its two sides) the same from its own fields
 */
const extraPlatesOf = (m: Move, d: Doc, what: string, notes: string[]): ExtraPlate[] => {
  const entries: Doc[] = (d.extraPlateEntries ?? []).length ? d.extraPlateEntries
    : d.extraPlate ? [{ entryDate: d.extraPlateDate, extraFrontSide: d.extraFrontSide, extraBackSide: d.extraBackSide, extraPlateDetails: {}, extraPlateColorReasons: {} }] : [];
  const out: ExtraPlate[] = [];
  entries.forEach((e, i) => {
    for (const side of ['front', 'back'] as const) {
      const colours = (side === 'front' ? e.extraFrontSide : e.extraBackSide)?.colors ?? {};
      for (const colour of COLOURS) {
        if (!colours[colour]) continue;
        const at = `${what}: extra plate ${i + 1} (${side} ${colour.toUpperCase()})`;
        // No reason kept (older plates; lead decision 2026-11-03 on the UAT data): "Not recorded", noted
        const reason = reasonOf(e.extraPlateColorReasons?.[side]?.[colour], d) ?? (notes.push(`${at}: no reason kept: "Not recorded"`), 'Not recorded');
        out.push({
          date: dayOf(m, e.entryDate, e.createdAt, d.extraPlateDate, d.updatedAt), designerId: designerOf(m, e.entryDesignerName, `${at}'s designer`, notes), side, colour,
          detail: colour === 'pantone' ? null : bounded(m, e.extraPlateDetails?.[side]?.[colour], 200, `${at}: its detail`), reason: bounded(m, reason, 500, `${at}: its reason`) ?? reason,
        });
      }
    }
  });
  const said = Number(d.noOfExtraPlates ?? 0);
  if (said && said !== out.length) notes.push(`${what}: says ${said} extra plate${said === 1 ? '' : 's'}, its entries tick ${out.length} colour${out.length === 1 ? '' : 's'}: the platform counts the ticked ones`);
  return out;
};

const modeOf = (m: Move, v: unknown, what: string): StepMode | null => {
  const s = low(v);
  if (s === '' || s === 'new') return 'new';
  if (s === 'repeat') return 'repeat';
  m.problems.stop('process_steps.mode', `${what}: mode "${v}" (new or repeat)`);
  return null;
};
const foilSideOf = (m: Move, on: unknown, colours: unknown, description: unknown, mode: unknown, what: string): FoilSide | null => {
  const isOn = ['yes', 'true', '1'].includes(low(on));
  const md = modeOf(m, mode, what);
  if (md === null) return null;
  return {
    on: isOn, colours: isOn ? [...new Set(String(colours ?? '').split(',').map((x) => x.trim()).filter(Boolean))] : [],
    description: bounded(m, description, 500, `${what}: its description`), mode: isOn ? md : 'new',
  };
};

/** A die drawing's type from its mode (rule process_steps.die_type) */
const drawingTypeOf = (m: Move, v: unknown, what: string): DrawingType | null => {
  const s = low(v);
  if (s === '' || s === 'auto') return 'auto';
  if (s === 'manual' || s === 'new') return 'manual';
  // A repeat reuses a die the current app does not name: moved as auto and listed for review (lead decision 2026-11-01)
  if (s === 'repeat') { m.problems.note(`${what}: a repeat die drawing (the die it reuses is not named in the current app): moved as auto; register its offset die on the platform`); return 'auto'; }
  m.problems.stop('process_steps.die_type', `${what}: mode "${v}" (auto, new / manual or repeat)`);
  return null;
};

/** A step's own details (rule process_steps.details), as the platform's kinds keep them */
export const detailsOf = (m: Move, kind: StepKind, d: Doc, what: string, notes: string[]): StepDetails | null => {
  switch (kind) {
    case 'printing_plate': {
      const frontPlates = countOf(m, d.noOfFrontPlate, `${what}: front plates`);
      const backPlates = countOf(m, d.noOfBackPlate, `${what}: back plates`);
      const extras = extraPlatesOf(m, d, what, notes);
      return frontPlates === null || backPlates === null ? null : { kind, frontPlates, backPlates, extras };
    }
    case 'coating_plate': {
      const plates = countOf(m, d.noOfPlate, `${what}: coating plates`);
      const extras: ExtraCoatingPlates[] = [];
      const n = Number(d.noOfExtraPlates ?? 0);
      if (n) {
        const count = countOf(m, d.noOfExtraPlates, `${what}: extra coating plates`, 1);
        const reason = reasonOf(null, d) ?? (notes.push(`${what}: ${n} extra coating plate${n === 1 ? '' : 's'} with no reason kept: "Not recorded"`), 'Not recorded');
        // The current app keeps no designer of the extra coating plates (only the step's): none
        if (count !== null) extras.push({ date: dayOf(m, d.extraPlateDate, d.updatedAt), designerId: null, count, reason: bounded(m, reason, 500, `${what}: the extra plates' reason`) ?? reason });
      } else if (d.extraPlate) notes.push(`${what}: extra plate ticked with none counted: no extra plates`);
      return plates === null ? null : { kind, plates, colourCode: bounded(m, d.colorCode, 50, `${what}: colour code`), extras };
    }
    case 'die_drawing': {
      const revisions: CorrectionRevision[] = [];
      (d.correctionInformation?.information ?? []).forEach((r: Doc, i: number) => {
        const at = `${what}: revision ${i + 1}`;
        const no = r.revisionNo === undefined || r.revisionNo === null ? null : Number(r.revisionNo);
        const date = dateOf(r.date);
        if (!date || no === null || !(Number.isInteger(no) && no >= 0 && no <= 999)) { m.problems.stop('process_steps.revisions', `${at} has no date or no whole revision number`); return; }
        revisions.push({
          date: localDay(date, m.cfg.timeZone) as string, designerId: m.user(r.designerName, `${at}'s designer`), revisionNo: no,
          reason: bounded(m, r.reason, 500, `${at}: reason`), otherReason: bounded(m, r.otherReason, 100, `${at}: other reason`),
        });
      });
      const drawingType = drawingTypeOf(m, d.mode, what);
      return drawingType === null ? null : { kind, reference: bounded(m, d.reference, 100, `${what}: reference`), revisions, drawingType };
    }
    case 'foils': {
      const front = foilSideOf(m, d.foilsFront, d.foilsColorFront, d.foilsFrontDesc, d.modeFront ?? d.mode, `${what}: front`);
      const back = foilSideOf(m, d.foilsBack, d.foilsColorBack, d.foilsBackDesc, d.modeBack ?? d.mode, `${what}: back`);
      if (front && back && !front.on && !back.on) notes.push(`${what}: no foils on either side (as the current app keeps it)`);
      return front && back ? { kind, front, back } : null;
    }
    case 'emboss': {
      const mode = modeOf(m, d.mode, what);
      return mode === null ? null : { kind, description: bounded(m, d.embossDesc, 500, `${what}: description`), mode };
    }
  }
};

/**
 * What a moved round says was sent (rule process_steps.rounds): the current app keeps no copy, so the snapshot is its
 * Job Sheet and the step as they stand at the move, labelled so (movedNote); the round's file and requirements are
 * the send's own
 */
const snapshotOf = (kind: StepKind, sheet: Doc | undefined, artworkId: string | null, details: StepDetails): RoundSnapshot & { movedNote: string } => ({
  kind,
  sheetNumber: text(sheet?.jobCardNo) ?? '',
  jobSize: text(sheet?.jobPaperSize),
  paperName: [text(sheet?.quality), text(sheet?.gsm), text(sheet?.mill)].filter(Boolean).join(' '),
  sheetQuantity: Math.max(0, Math.round(num(sheet?.jobSheetQuantity))),
  machine: null,
  rows: (sheet?.artWorkDetails ?? []).filter((r: Doc) => !artworkId || refId(r.artWorkId) === artworkId)
    .map((r: Doc) => ({ artworkNumber: text(r.artWorkNo) ?? '', designNumber: null, sobNumber: text(r.sobNo) ?? '', productName: text(r.productName) ?? '', ups: Math.round(num(r.ups)) })),
  sides: null,
  details,
  movedNote: 'Moved from the current app, which keeps no copy of what was sent: the Job Sheet and the step as they stood at the move; the file and requirements are the send\'s own',
});

/** The words the current app logs for a send without requirements */
const DEFAULT_SEND_WORDS = /^plate details sent to recipient/i;

/** When a record was made (its _id's time when it has no createdAt) */
export const createdOf = (d: Doc): Date => dateOf(d.createdAt) ?? new Date(parseInt(String(d._id).slice(0, 8), 16) * 1000);

/**
 * A cancelled step's reason (rule process_steps.cancelled): the record's own, else the reason of its delete or cancel
 * in the audit log, else none given; a deleted one says it was deleted
 */
export const cancelReasonOf = (d: Doc, logs: Doc[]): string => {
  const generic = ['', 'soft deleted', 'cancelled', 'no reason provided', 'updated'];
  const own = text(d.cancelReason);
  const logged = logs.filter((a) => ['DELETE', 'CANCEL'].includes(String(a.action)) && !generic.includes(low(a.reason)))
    .sort((x, y) => (dateOf(y.createdAt)?.getTime() ?? 0) - (dateOf(x.createdAt)?.getTime() ?? 0))[0];
  const why = own && !generic.includes(low(own)) ? own : text(logged?.reason);
  if (d.status === 2) return why ? `Deleted in the current app: ${why}` : 'Deleted in the current app (no reason given)';
  return why ?? 'Cancelled in the current app (no reason given)';
};

/** The audit log by model and record (its reasons) */
export const auditIndex = (m: Move): Map<string, Doc[]> => {
  const out = new Map<string, Doc[]>();
  for (const a of m.src.all('auditlogs')) {
    const k = `${a.moduleName}|${refId(a.documentId)}`;
    pushTo(out, k, a);
  }
  return out;
};

/** The records in the order they were made, each with its platform number (rule process_steps.numbers) */
export const numbered = (m: Move, records: Doc[], prefix: string): { d: Doc; number: string; createdAt: Date }[] => {
  const perYear = new Map<string, number>();
  return records.map((d) => ({ d, createdAt: createdOf(d) }))
    .sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime() || String(x.d._id).localeCompare(String(y.d._id)))
    .map(({ d, createdAt }) => {
      const year = (localDay(createdAt, m.cfg.timeZone) as string).slice(0, 4);
      const n = (perYear.get(year) ?? 0) + 1;
      perYear.set(year, n);
      return { d, createdAt, number: `${prefix}-${year}-${String(n).padStart(4, '0')}` };
    });
};

/**
 * Process steps (rules process_steps.*): the current app's printing plates, coating plates, die drawings, foils and
 * emboss as the platform's process steps (doc type PS), linked from their Job Sheet (processed_as); its sends as
 * rounds and a die drawing's designer decisions as reviews where they map one to one; every log line and vendor
 * response in the step's change log. Tracking links are not moved.
 */
export const processStepsStep: Step = {
  type: 'process_steps',
  label: 'Process steps (printing plates, coating plates, die drawings, foils, emboss)',
  plan: (m: Move) => {
    const b = m.builder('process_steps', 'Process steps (printing plates, coating plates, die drawings, foils, emboss)');
    const notes: string[] = [];
    const sourceOf = new Map<string, (typeof STEP_SOURCES)[number]>();
    for (const s of STEP_SOURCES) for (const d of m.src.all(s.collection)) sourceOf.set(`${s.collection}|${d._id}`, s);
    const records = STEP_SOURCES.flatMap((s) => m.src.all(s.collection).map((d) => ({ ...d, __collection: s.collection })));
    const audit = auditIndex(m);
    const open = new Map<string, string>();
    const rows: Record<string, unknown>[] = [];
    const rounds: Record<string, unknown>[] = [];
    const reviews: Record<string, unknown>[] = [];
    const counts: Record<string, Record<string, number>> = {};
    for (const { d, number, createdAt } of numbered(m, records, 'PS')) {
      b.read += 1;
      const s = sourceOf.get(`${d.__collection}|${d._id}`)!;
      const what = `${s.module} ${d._id} (${number})`;
      const id = m.id(s.collection, d._id);
      // Its Job Sheet no longer in the current app, or not moved: the step is not moved (lead decision 2026-11-03)
      if (m.orphan('jobsheetpreparations', d.jobCardNo) || m.isSkipped('jobsheetpreparations', d.jobCardNo)) {
        m.skip(s.collection, d._id, `${what}: its Job Sheet ${refId(d.jobCardNo)} ${m.isSkipped('jobsheetpreparations', d.jobCardNo) ? 'is not moved' : 'is no longer in the current app'}`);
        continue;
      }
      const status = stepStatusOf(m, s.kind, d, s.statusField, what);
      const details = detailsOf(m, s.kind, d, what, notes);
      const sheetId = m.ref('jobsheetpreparations', d.jobCardNo, `${what}: its Job Sheet`);
      const perArtwork = s.kind === 'foils' || s.kind === 'emboss';
      let artworkId: string | null = null; let sobId: string | null = null; let orderId: string | null = null;
      if (perArtwork) {
        // Foils and emboss are for one ArtWork, with its SOB and order (as the platform's)
        // Its ArtWork no longer in the current app, or not moved: none, noted
        if (m.orphan('artworks', d.artWorkId) || m.isSkipped('artworks', d.artWorkId)) notes.push(`${what}: its ArtWork ${refId(d.artWorkId)} is not moved: none`);
        else artworkId = m.ref('artworks', d.artWorkId, `${what}: its ArtWork`);
        const aw = m.src.byId('artworks', d.artWorkId);
        const sob = aw && refId(aw.salesOrderBookingId) ? m.src.byId('salesorderbookings', aw.salesOrderBookingId) : undefined;
        if (sob) { sobId = m.id('salesorderbookings', sob._id); orderId = m.ref('orderreceiveds', sob.orderReceivedId, `${what}: its ArtWork's order`, false); }
      }
      const supplierId = vendorOf(m, vendorField(s.kind, d), `${what}: its vendor`);
      const machineId = s.kind === 'printing_plate' ? machineOf(m, d.printingPlateMachine, what, notes) : s.kind === 'coating_plate' ? machineOf(m, d.coatingPlateMachine, what, notes) : null;
      const designerId = s.kind === 'die_drawing' ? m.user(d.designer, `${what}: its designer`)
        : s.kind === 'emboss' && refId(d.designerId) ? m.user(d.designerId, `${what}: its designer`)
          : designerOf(m, d.designerName, `${what}: its designer`, notes);
      const createdBy = m.user(d.createdBy, `${what}: who made it`);
      if (!status || !details || !sheetId || (perArtwork && !artworkId)) continue;

      // One open step per sheet, kind and ArtWork (rule process_steps.one_open)
      if (!(CLOSED_STATUSES as readonly string[]).includes(status)) {
        const key = `${sheetId}|${s.kind}|${artworkId ?? ''}`;
        if (open.has(key)) m.problems.stop('process_steps.one_open', `${what} and ${open.get(key)} are both open for the same Job Sheet${artworkId ? ' and ArtWork' : ''}: the platform keeps one open step of a kind`);
        else open.set(key, what);
      }
      const logs: Doc[] = (d.plateLogs ?? []).filter((l: Doc) => l && l.action);
      const sends = logs.filter(isSendLog);
      const cancelReason = status === 'cancelled' ? cancelReasonOf(d, audit.get(`${s.module}|${d._id}`) ?? []) : null;
      const updatedAt = dateOf(d.updatedAt) ?? createdAt;
      rows.push({
        id, tenantId: m.tenantId, companyId: m.companyId, plantId: m.plantId, kind: s.kind, sheetId, artworkId, sobId, orderId, supplierId, machineId, designerId, details,
        toolId: null, fileUrl: text(d.plateFileUrl), fileName: null, requirements: bounded(m, d.plateRequirements, 2000, `${what}: requirements`), currentRound: sends.length,
        cancelReason, createdBy, createdAt, updatedAt,
      });
      b.doc({
        id, docType: PS, number, status, createdBy, createdAt, updatedAt,
        source: { collection: s.collection, id: String(d._id), status: `status ${d.status}; ${s.statusField} ${d[s.statusField] ?? 'none'}; plateStatus ${d.plateStatus ?? 'none'}` },
        from: [{ id: sheetId, relation: PROCESSED_AS }],
      });
      const byKind = (counts[s.kind] ??= {});
      byKind[status] = (byKind[status] ?? 0) + 1;

      // Rounds: each send of the log, with its own file (rule process_steps.rounds); a send without its file: none
      const roundIds: { id: string; no: number; at: Date }[] = [];
      if (sends.length && sends.every((l) => text(l.fileUrl))) {
        const sheet = m.src.byId('jobsheetpreparations', d.jobCardNo);
        sends.forEach((l, i) => {
          const no = i + 1;
          const rid = m.id(`${s.collection}.rounds`, `${d._id}:${no}`);
          const last = no === sends.length;
          const at = dateOf(l.timestamp) ?? createdAt;
          rounds.push({
            id: rid, tenantId: m.tenantId, stepId: id, roundNo: no, supplierId: last ? supplierId : null, supplierName: last && supplierId ? vendorName(m, vendorField(s.kind, d)) : null,
            fileUrl: text(l.fileUrl), fileName: null, requirements: DEFAULT_SEND_WORDS.test(String(l.comments ?? '')) ? null : bounded(m, l.comments, 2000, `${what}: send ${no}'s requirements`),
            snapshot: snapshotOf(s.kind, sheet, refId(d.artWorkId), details), sentBy: m.user(l.performedBy, `${what}: who sent it (send ${no})`), sentAt: at,
          });
          roundIds.push({ id: rid, no, at });
        });
      } else if (sends.length) notes.push(`${what}: a send of its log has no file: its ${sends.length} send${sends.length === 1 ? '' : 's'} are in its change log only (no rounds)`);

      // A die drawing's designer decisions as reviews, one per round (rule process_steps.reviews)
      if (s.kind === 'die_drawing' && roundIds.length) {
        const decisions = logs.filter((l) => DESIGNER_DECISION[low(l.action)]);
        const placed = decisions.map((l) => ({ l, round: [...roundIds].reverse().find((r) => r.at.getTime() <= (dateOf(l.timestamp) ?? createdAt).getTime()) }));
        const roundsHit = placed.map((x) => x.round?.id);
        if (placed.some((x) => !x.round) || new Set(roundsHit).size !== roundsHit.length) {
          notes.push(`${what}: its ${decisions.length} designer decisions are not one per send: in its change log only`);
        } else {
          for (const { l, round } of placed) {
            reviews.push({
              id: m.id('diedrawings.reviews', `${d._id}:${round!.no}`), tenantId: m.tenantId, stepId: id, roundId: round!.id, decision: DESIGNER_DECISION[low(l.action)],
              comments: bounded(m, l.comments, 2000, `${what}: the designer's comments`), fileUrl: null, decidedBy: m.user(l.performedBy, `${what}: the designer's decision`), decidedAt: dateOf(l.timestamp) ?? createdAt,
            });
          }
        }
      } else if (s.kind === 'die_drawing' && logs.some((l) => DESIGNER_DECISION[low(l.action)])) notes.push(`${what}: designer decisions without a moved send: in its change log only`);

      // The history: every log line and vendor response, as the current app recorded them
      for (const l of logs) {
        b.change({
          docType: PS, docId: id, action: 'update', userId: m.user(l.performedBy, `${what}: its log "${l.action}"`), at: dateOf(l.timestamp) ?? createdAt,
          changes: [{ field: 'currentAppLog', from: null, to: { action: l.action, by: text(l.performedByName), role: text(l.performedByRole), fileUrl: text(l.fileUrl) } }],
          reason: `Current app: ${l.action}${text(l.comments) ? ` (${text(l.comments)})` : ''}`,
        });
      }
      for (const r of d.vendorResponses ?? []) {
        b.change({
          docType: PS, docId: id, action: 'update', userId: null, at: dateOf(r.receivedAt) ?? createdAt,
          changes: [{ field: 'vendorResponse', from: null, to: { from: text(r.emailFrom), fileUrl: text(r.fileUrl), comments: text(r.comments) } }],
          reason: `Current app: the vendor's emailed response${text(r.emailFrom) ? ` from ${text(r.emailFrom)}` : ''}`,
        });
      }
      if (status === 'cancelled') {
        b.change({ docType: PS, docId: id, action: 'cancel', userId: m.user(d.updatedBy, `${what}: who cancelled it`), at: updatedAt, changes: [{ field: 'status', from: null, to: 'cancelled' }], reason: cancelReason });
      }
      if (text(d.plateToken) && !(CLOSED_STATUSES as readonly string[]).includes(status)) notes.push(`${what}: its vendor's tracking link is not moved: sent again from the platform when needed`);
      b.map(s.collection, d._id, 'process_steps', id);
    }
    b.rows(processSteps, rows);
    b.rows(processStepRounds, rounds);
    b.rows(processStepReviews, reviews);
    for (const [kind, by] of Object.entries(counts)) b.note(`${kind.replace(/_/g, ' ')}: ${Object.entries(by).map(([st, c]) => `${c} ${st.replace(/_/g, ' ')}`).join(', ')}`);
    b.note(`${rows.length} process steps, ${rounds.length} rounds, ${reviews.length} designer reviews; tracking links not moved`);
    for (const x of notes) b.note(x);
    return b.build();
  },
};

export const processStepsSteps: Step[] = [processStepsStep];
