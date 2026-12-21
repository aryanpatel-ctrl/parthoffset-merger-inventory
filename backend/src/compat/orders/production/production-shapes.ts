import type { JobCardProcess, JobCardRow } from '../../../db/schema/production';
import type { PrintSide } from '../../../db/schema/sales';
import { oldCode } from '../../compat-shapes';
import { recordStatus } from '../orders-shared';
import type { OrderNames, PaperFacts } from './production-lookups';
import { sizeText } from './production-lookups';
import { versionOf } from '../../compat-version';

/**
 * The current app's Job Sheet (JobSheetPreparation) and Job Card (JobCardGenerate) documents, from the platform's (pure:
 * no database). Field names as main:backend/modules/production/models/jobSheetPreparation.model.js and
 * main:backend/modules/process_approval/models/jobCardGenerate.model.js; ids stay platform UUIDs here and become legacy ids
 * when the controller wraps the answer in mongoIds. Where the platform keeps a thing elsewhere (a sheet's category and
 * paper type are its orders', its colours its SOBs'), it is read from there; what it does not keep is left out.
 */

type Row = Record<string, unknown>;
const yesNo = (v: boolean | null | undefined) => (v ? 'yes' : 'no');

/** The Job Sheet as the platform's JobSheetService.get gives it */
export interface PlatformSheet {
  id: string; number: string; status: string; companyId: string; plantId: string; paperItemId: string; paperCode: string; paperName: string;
  jobSize: string | null; paperCut: number; wastage: number; machineName: string | null; frontImageUrl: string; backImageUrl: string | null; notes: string | null;
  frontInk: unknown; backInk: unknown;
  sheetQuantity: number; paperSheets: number; revision: number; postingDate?: string; completedAt: Date | null; cancelReason: string | null; createdBy: string | null; createdAt: Date; updatedAt: Date;
  warnings: string[]; completionWarnings: string[]; maxOverOrder?: number;
  rows: {
    id: string; lineNo: number; artworkId: string; artworkNumber: string; designNumber?: string | null; artworkStatus: string; sobId: string; sobNumber: string; orderId: string; orderNumber: string;
    clientName: string; productName: string; orderQuantity: number; ups: number; productionQty: number; completedQty: number; closedQty: number; pendingQty: number; openingPendingQty?: number;
    artworkRevision: string | null; piecesPerPack: number | null; separatedWidthIn: number | null; separatedLengthIn: number | null; separatedSheetsPerParent: number | null;
    batches: { id: string; lineNo: number; batchId: string | null; name: string; orderQuantity: number | null; ups: number; productionQty: number; completedQty: number; closedQty: number; pendingQty: number; openingPendingQty?: number }[];
  }[];
}

/** An SOB's process, as the platform keeps it (SobService.get) */
export interface SobProcess {
  id: string; processSide: string | null; boxStyle: string | null; sizeInMm: string | null; front: PrintSide; back: PrintSide; dieCut: boolean; emboss: boolean; dieCutEmboss: boolean;
  cutting: boolean; folding: boolean; bindingId: string | null; pestingId: string | null; backToBackPesting: boolean; windowPesting: boolean; comment: string | null;
  order?: { productId?: string } | null;
}

/** What else an old document needs besides the platform's own: names and the SOBs' process */
export interface ShapeExtras {
  paper?: PaperFacts | null;
  orders?: Map<string, OrderNames>;
  sobs?: Map<string, SobProcess>;
  options?: Map<string, string>;
}

const side = (s: PrintSide | null | undefined) => ({
  colors: { c: !!s?.colors?.c, m: !!s?.colors?.m, y: !!s?.colors?.y, k: !!s?.colors?.k, pantone: !!s?.colors?.pantone },
  pantoneInkCodes: s?.pantoneInkIds ?? [],
});

const names = (ids: string[] | undefined, options?: Map<string, string>) => (ids ?? []).map((id) => options?.get(id) ?? id);

/** An artwork row's process fields as the current app copies them from its SOB (artWorkDetails[]) */
const processOfSob = (sob: SobProcess | undefined, options?: Map<string, string>): Row => {
  if (!sob) return {};
  return {
    printingFrontSide: side(sob.front), printingBackSide: side(sob.back),
    frontPantoneInkCode: sob.front?.pantoneInkIds ?? [], backPantoneInkCode: sob.back?.pantoneInkIds ?? [],
    frontCoating: sob.front?.coatingIds ?? [], backCoating: sob.back?.coatingIds ?? [],
    frontLamination: names(sob.front?.laminationIds, options), backLamination: names(sob.back?.laminationIds, options),
    frontFoils: yesNo(sob.front?.foils), frontFoilsDetails: sob.front?.foilsDetails ?? [], backFoils: yesNo(sob.back?.foils), backFoilsDetails: sob.back?.foilsDetails ?? [],
    frontUv: yesNo(sob.front?.spotUv), backUv: yesNo(sob.back?.spotUv),
    dieCut: yesNo(sob.dieCut), emboss: yesNo(sob.emboss), dieCutEmboss: yesNo(sob.dieCutEmboss), cutting: yesNo(sob.cutting), folding: yesNo(sob.folding),
    binding: sob.bindingId ? options?.get(sob.bindingId) ?? null : null, pesting: sob.pestingId ? options?.get(sob.pestingId) ?? null : null,
    backToBackPesting: yesNo(sob.backToBackPesting), windowPesting: yesNo(sob.windowPesting), boxStyle: sob.boxStyle,
  };
};

/** Both sides' colours of several SOBs together (the current Job Card's printingFrontSide / printingBackSide) */
const together = (sides: (PrintSide | null | undefined)[]) => {
  const out = side(null);
  for (const s of sides) {
    const one = side(s);
    (['c', 'm', 'y', 'k', 'pantone'] as const).forEach((k) => { out.colors[k] = out.colors[k] || one.colors[k]; });
    out.pantoneInkCodes = [...new Set([...out.pantoneInkCodes, ...one.pantoneInkCodes])];
  }
  return out;
};

/** The current app's category / paperType / paperTypes of a document, from its orders (first order first) */
const mastersOf = (orderIds: string[], orders?: Map<string, OrderNames>) => {
  const list = orderIds.map((o) => orders?.get(o)).filter((x): x is OrderNames => !!x);
  const first = list[0];
  const types = [...new Map(list.filter((o) => o.paperTypeId).map((o) => [o.paperTypeId as string, { _id: o.paperTypeId, id: o.paperTypeId, name: o.paperTypeName }])).values()];
  return {
    category: first?.categoryId ? { _id: first.categoryId, id: first.categoryId, name: first.categoryName } : null,
    paperType: types[0] ?? null,
    paperTypes: types,
  };
};

const paperOf = (paper: PaperFacts | null | undefined) => ({
  quality: paper?.quality ?? null, mill: paper?.mill ?? null, gsm: paper?.gsm ?? null, paperName: paper?.name ?? null, paperCode: paper?.code ?? null,
});

/**
 * The current app's Job Sheet. Its "Job Card No" (jobCardNo, typed on the form) is the sheet's own number, kept as typed
 * (261030-A: what the job's PDF prints; owner 2026-11-04), and its Job Card takes it. jobSheetStatus pending / complete (a cancelled sheet:
 * status 3, as the current list's Cancel); jobCardFlag 'done' once a Job Card (not cancelled) is made from it.
 * `steps`: the process step kinds already made from the sheet (isPrintingPlateSent …).
 */
export const oldJobSheet = (s: PlatformSheet, x: ShapeExtras & {
  liveCard?: { id: string; number: string } | null; stepKinds?: string[];
  processSteps?: { kind: string; label: string; steps: { id: string; number: string | null; status: string }[] }[];
} = {}) => {
  const masters = mastersOf(s.rows.map((r) => r.orderId), x.orders);
  const kinds = new Set(x.stepKinds ?? []);
  return {
    id: s.id,
    jobCardNo: s.number,
    jobSheetNo: s.number,
    number: s.number,
    ...masters,
    artWork: s.rows.map((r) => ({
      _id: r.artworkId, id: r.artworkId, artWorkNo: r.artworkNumber, artWorkNumber: r.designNumber || r.artworkNumber, sobNo: r.sobNumber, artWorkStatus: oldCode('artwork', r.artworkStatus),
      salesOrderBookingId: { _id: r.sobId, id: r.sobId, sobNo: r.sobNumber, orderReceivedId: { _id: r.orderId, id: r.orderId, orderNo: r.orderNumber } },
      orderQuantity: r.orderQuantity, pendingQty: r.pendingQty,
    })),
    artWorkDetails: s.rows.map((r) => {
      const o = x.orders?.get(r.orderId);
      const sob = x.sobs?.get(r.sobId);
      return {
        _id: r.id, id: r.id, artWorkId: r.artworkId, productId: sob?.order?.productId ?? null, sobNo: r.sobNumber, artWorkNo: r.artworkNumber, artWorkNumber: r.designNumber || r.artworkNumber, orderNo: r.orderNumber,
        artWork: o?.artworkKind ?? 'new', jobType: o?.artworkKind ?? 'new', clientName: r.clientName, poNo: o?.poNo ?? null, productName: r.productName,
        paper: o?.paperTypeName ?? null, gsm: o?.gsm ?? null, ups: r.ups, orderQuantity: r.orderQuantity, orderQty: r.orderQuantity, productionQty: r.productionQty,
        pendingQty: r.pendingQty, completedProductionQty: r.completedQty, pendingQtyManuallyClosed: r.closedQty !== 0, artWorkStatus: oldCode('artwork', r.artworkStatus),
        // Pending before this sheet: what the server checks the production against (the form and list read it first)
        openingPendingQty: r.openingPendingQty ?? null,
        artworkRevision: r.artworkRevision, piecesPerPack: r.piecesPerPack, separatedWidthIn: r.separatedWidthIn, separatedLengthIn: r.separatedLengthIn, separatedSheetsPerParent: r.separatedSheetsPerParent,
        artWorkBatches: r.batches.map((b) => ({
          batchId: b.batchId, batchName: b.name, orderQty: b.orderQuantity, ups: b.ups, productionQty: b.productionQty, pendingQty: b.pendingQty,
          openingPendingQty: b.openingPendingQty ?? null, completedProductionQty: b.completedQty, pendingQtyManuallyClosed: b.closedQty !== 0,
        })),
        ...processOfSob(sob, x.options),
      };
    }),
    ...paperOf(x.paper),
    paperItemId: s.paperItemId,
    jobPaperSize: sizeText(x.paper),
    jobSize: s.jobSize,
    paperCut: s.paperCut,
    wastage: s.wastage,
    machineName: s.machineName,
    frontImage: s.frontImageUrl,
    backImage: s.backImageUrl,
    frontInkReading: s.frontInk,
    backInkReading: s.backInk,
    extraNotes: s.notes,
    jobSheetQuantity: String(s.sheetQuantity),
    sheetQuantity: s.sheetQuantity,
    totalSheet: s.paperSheets,
    jobSheetStatus: s.status === 'complete' ? 'complete' : 'pending',
    jobCardFlag: x.liveCard ? 'done' : 'pending',
    jobCard: x.liveCard ? { _id: x.liveCard.id, id: x.liveCard.id, jobCardNo: x.liveCard.number } : null,
    processSteps: (x.processSteps ?? []).map((p) => ({ ...p, steps: p.steps.map((st) => ({ _id: st.id, id: st.id, number: st.number, status: st.status })) })),
    isPrintingPlateSent: kinds.has('printing_plate'), isCoatingPlateSent: kinds.has('coating_plate'), isDieDrawingSent: kinds.has('die_drawing'),
    isFoilsSent: kinds.has('foils'), isEmbossSent: kinds.has('emboss'),
    warnings: s.warnings,
    completionWarnings: s.completionWarnings,
    maxOverOrder: s.maxOverOrder ?? null,
    status: recordStatus(s.status),
    cancelReason: s.cancelReason,
    completedAt: s.completedAt,
    // ERPNext's Posting Date and the revision it is on (Reopen moves it)
    postingDate: s.postingDate ?? null,
    revision: s.revision,
    createdBy: s.createdBy,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    // Its version (the current app's __v), sent back by the form on save
    __v: versionOf(s.updatedAt as Date | string | null),
  };
};

/** A Job Sheet row's facts as a list page reads them for all its sheets at once (the list's own columns) */
export interface SheetRowFacts {
  sheetId: string; artworkId: string; artworkNumber: string | null; artworkStatus: string; sobNumber: string | null; orderId: string; clientName: string; productName: string;
}

/**
 * A Job Sheet list row (the platform's list row; never the whole sheet): with its rows' ArtWorks, SOBs, clients, products
 * and their orders' category, paper type and GSM when the page read them (`lines`, `orders`), as the lists show them
 */
export const oldJobSheetRow = (
  r: { id: string; number: string | null; status: string; paperName: string; sheetQuantity: number; wastage: number; paperCut: number; machineName: string | null; paperSheets: number; artworkNumbers: string[]; sobNumbers: string[]; jobCardFlag: string; createdAt: Date },
  lines: SheetRowFacts[] = [], orders?: Map<string, OrderNames>,
) => ({
  id: r.id, jobCardNo: r.number, jobSheetNo: r.number, number: r.number, paperName: r.paperName, sheetQuantity: r.sheetQuantity, jobSheetQuantity: String(r.sheetQuantity),
  totalSheet: r.paperSheets, wastage: r.wastage, paperCut: r.paperCut, machineName: r.machineName,
  ...mastersOf(lines.map((l) => l.orderId), orders),
  artWork: lines.map((l) => ({ _id: l.artworkId, id: l.artworkId, artWorkNo: l.artworkNumber, artWorkNumber: l.artworkNumber, sobNo: l.sobNumber, artWorkStatus: oldCode('artwork', l.artworkStatus) })),
  artWorkDetails: lines.length
    ? lines.map((l) => {
      const o = orders?.get(l.orderId);
      return {
        artWorkId: l.artworkId, artWorkNo: l.artworkNumber, sobNo: l.sobNumber, clientName: l.clientName, productName: l.productName, poNo: o?.poNo ?? null,
        paper: o?.paperTypeName ?? null, gsm: o?.gsm ?? null, artWorkStatus: oldCode('artwork', l.artworkStatus),
      };
    })
    : r.artworkNumbers.map((n, i) => ({ artWorkNo: n, sobNo: r.sobNumbers[i] ?? r.sobNumbers[0] ?? null })),
  jobSheetStatus: r.status === 'complete' ? 'complete' : 'pending', jobCardFlag: r.jobCardFlag === 'Done' ? 'done' : 'pending', status: recordStatus(r.status), createdAt: r.createdAt,
});

/** The Job Card as the platform's JobCardService.get gives it */
export interface PlatformCard {
  id: string; number: string; status: string; companyId: string; plantId: string; sheetId: string; sheetNumber: string; sheetRevision: number; typedNumber: boolean;
  paperItemId: string; paperName: string; jobSize: string | null; machineId?: string | null; machineName: string | null; sheetQuantity: number; wastage: number; paperCut: number; paperSheets: number;
  rows: JobCardRow[]; process: JobCardProcess; notes: string | null; completedAt: Date | null; cancelReason: string | null; createdBy: string | null; createdAt: Date; updatedAt: Date;
  increases: unknown[];
}

/** A card's MRs (oldest first) and its demand's step, as its page and its list row read them */
type CardMaterialExtras = { mrs?: { id: string; number: string; status: string; mrType: string }[]; demandStatus?: string | null };

/**
 * A Job Card list row (Production Planning, the pending list, a dropdown): the card as its page reads it but the SOBs'
 * process (each row's colours, coatings, finishing), the colours together and its increases, which no list shows. Made
 * from the card's head and rows read for the whole page at once (JobCardService.getMany), with its orders' names and its
 * paper read once for the page too; oldJobCard adds the rest for the card's own page
 */
export const oldJobCardRow = (c: Omit<PlatformCard, 'process' | 'increases'>, x: Pick<ShapeExtras, 'paper' | 'orders'> & CardMaterialExtras = {}) => {
  const masters = mastersOf(c.rows.map((r) => r.orderId), x.orders);
  const details = c.rows.map((r) => {
    const o = x.orders?.get(r.orderId);
    return {
      artWorkId: r.artworkId, sobNo: r.sobNumber, artWorkNo: r.artworkNumber, artWorkNumber: o?.artworkNumber || r.artworkNumber, orderNo: r.orderNumber, artWork: o?.artworkKind ?? 'new', jobType: o?.artworkKind ?? 'new',
      clientName: r.clientName, poNo: o?.poNo ?? null, productName: r.productName, paper: o?.paperTypeName ?? null, gsm: o?.gsm ?? null, ups: r.ups,
      orderQuantity: r.orderQuantity, productionQty: r.productionQty,
      artWorkBatches: r.batches.map((b) => ({ batchId: b.batchId, batchName: b.name, orderQty: b.orderQuantity, ups: b.ups, productionQty: b.productionQty })),
    };
  });
  const live = (x.mrs ?? []).filter((m) => m.status !== 'cancelled');
  const main = live.find((m) => m.mrType === 'job') ?? live[0] ?? null;
  return {
    id: c.id,
    // Its Job Sheet as the form reads it: the sheet's paper size is the form's Sheet Size when the card has no job size
    jobCardNo: { _id: c.sheetId, id: c.sheetId, jobCardNo: c.number, jobSheetNo: c.sheetNumber, jobPaperSize: sizeText(x.paper), jobSize: c.jobSize, artWorkDetails: details },
    jobCardNumber: c.number,
    number: c.number,
    jobSheetId: c.sheetId,
    jobSheetNo: c.sheetNumber,
    date: c.createdAt,
    ...masters,
    ...paperOf(x.paper),
    paperItemId: c.paperItemId,
    paperName: c.paperName,
    sheetSize: sizeText(x.paper),
    jobSize: c.jobSize,
    machineName: c.machineName,
    // The press it prints on, for the form's Press field
    pressId: c.machineId ?? null,
    jobSheetQuantity: c.sheetQuantity,
    sheetQuantity: c.sheetQuantity,
    wastage: c.wastage,
    paperCut: c.paperCut,
    totalSheet: c.paperSheets,
    paperSheetQty: c.paperSheets,
    totalJobSheetQty: c.sheetQuantity + c.wastage,
    artWorkDetails: details,
    // The stored stock check (as the current app keeps its Verify Stock result): open cards show its result
    jobCardStatus: c.status,
    mrCreated: !!main,
    materialRequisitionId: main?.id ?? null,
    // Its material's step: draft (its MR not made yet: Create MR), then its MR's status
    demandStatus: x.demandStatus ?? null,
    extraNotes: c.notes,
    status: recordStatus(c.status),
    cancelReason: c.cancelReason,
    completedAt: c.completedAt,
    createdBy: c.createdBy,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    __v: versionOf(c.updatedAt as Date | string | null),
  };
};

/**
 * The current app's Job Card. jobCardNo is its Job Sheet, populated (the current model's ref), carrying the card's
 * number in its jobCardNo as the current list reads it (row.jobCardNo.jobCardNo); the card's own number is jobCardNumber
 * too. jobCardStatus is its status in the flow (open, complete), set by the flow alone; a
 * cancelled card is status 3. mrCreated: an MR made from it that is not cancelled. Its list row (oldJobCardRow) with
 * each row's SOB process, both sides' colours together and its increases
 */
export const oldJobCard = (c: PlatformCard, x: ShapeExtras & CardMaterialExtras = {}) => {
  const row = oldJobCardRow(c, x);
  const sobOf = new Map(c.process.sobs.map((s) => [s.sobId, s]));
  const details = row.artWorkDetails.map((d, i) => {
    const s = sobOf.get(c.rows[i].sobId);
    const sob: SobProcess | undefined = s ? {
      id: s.sobId, processSide: s.processSide, boxStyle: s.boxStyle, sizeInMm: s.sizeInMm, front: s.front, back: s.back,
      dieCut: !!s.finishing.dieCut, emboss: !!s.finishing.emboss, dieCutEmboss: !!s.finishing.dieCutEmboss, cutting: !!s.finishing.cutting, folding: !!s.finishing.folding,
      bindingId: (s.finishing.bindingId as string | null) ?? null, pestingId: (s.finishing.pestingId as string | null) ?? null,
      backToBackPesting: !!s.finishing.backToBackPesting, windowPesting: !!s.finishing.windowPesting, comment: (s.finishing.comment as string | null) ?? null,
    } : undefined;
    return { ...d, ...processOfSob(sob, x.options) };
  });
  return {
    ...row,
    jobCardNo: { ...row.jobCardNo, artWorkDetails: details },
    printingFrontSide: together(c.process.sobs.map((s) => s.front)),
    printingBackSide: together(c.process.sobs.map((s) => s.back)),
    artWorkDetails: details,
    increases: c.increases,
  };
};
