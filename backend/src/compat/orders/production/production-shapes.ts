import type { JobCardProcess, JobCardRow } from '../../../db/schema/production';
import type { PrintSide } from '../../../db/schema/sales';
import { oldCode } from '../../compat-shapes';
import { recordStatus } from '../orders-shared';
import type { OrderNames, PaperFacts } from './production-lookups';
import { sizeText } from './production-lookups';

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
  sheetQuantity: number; paperSheets: number; revision: number; completedAt: Date | null; cancelReason: string | null; createdBy: string | null; createdAt: Date; updatedAt: Date;
  warnings: string[];
  rows: {
    id: string; lineNo: number; artworkId: string; artworkNumber: string; artworkStatus: string; sobId: string; sobNumber: string; orderId: string; orderNumber: string;
    clientName: string; productName: string; orderQuantity: number; ups: number; productionQty: number; completedQty: number; closedQty: number; pendingQty: number;
    batches: { id: string; lineNo: number; batchId: string | null; name: string; orderQuantity: number | null; ups: number; productionQty: number; completedQty: number; closedQty: number; pendingQty: number }[];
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
export const oldJobSheet = (s: PlatformSheet, x: ShapeExtras & { liveCard?: { id: string; number: string } | null; stepKinds?: string[] } = {}) => {
  const masters = mastersOf(s.rows.map((r) => r.orderId), x.orders);
  const kinds = new Set(x.stepKinds ?? []);
  return {
    id: s.id,
    jobCardNo: s.number,
    jobSheetNo: s.number,
    number: s.number,
    ...masters,
    artWork: s.rows.map((r) => ({
      _id: r.artworkId, id: r.artworkId, artWorkNo: r.artworkNumber, artWorkNumber: r.artworkNumber, sobNo: r.sobNumber, artWorkStatus: oldCode('artwork', r.artworkStatus),
      salesOrderBookingId: { _id: r.sobId, id: r.sobId, sobNo: r.sobNumber, orderReceivedId: { _id: r.orderId, id: r.orderId, orderNo: r.orderNumber } },
      orderQuantity: r.orderQuantity, pendingQty: r.pendingQty,
    })),
    artWorkDetails: s.rows.map((r) => {
      const o = x.orders?.get(r.orderId);
      const sob = x.sobs?.get(r.sobId);
      return {
        _id: r.id, id: r.id, artWorkId: r.artworkId, productId: sob?.order?.productId ?? null, sobNo: r.sobNumber, artWorkNo: r.artworkNumber, orderNo: r.orderNumber,
        artWork: o?.artworkKind ?? 'new', jobType: o?.artworkKind ?? 'new', clientName: r.clientName, poNo: o?.poNo ?? null, productName: r.productName,
        paper: o?.paperTypeName ?? null, gsm: o?.gsm ?? null, ups: r.ups, orderQuantity: r.orderQuantity, orderQty: r.orderQuantity, productionQty: r.productionQty,
        pendingQty: r.pendingQty, completedProductionQty: r.completedQty, pendingQtyManuallyClosed: r.closedQty !== 0, artWorkStatus: oldCode('artwork', r.artworkStatus),
        artWorkBatches: r.batches.map((b) => ({
          batchId: b.batchId, batchName: b.name, orderQty: b.orderQuantity, ups: b.ups, productionQty: b.productionQty, pendingQty: b.pendingQty,
          completedProductionQty: b.completedQty, pendingQtyManuallyClosed: b.closedQty !== 0,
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
    isPrintingPlateSent: kinds.has('printing_plate'), isCoatingPlateSent: kinds.has('coating_plate'), isDieDrawingSent: kinds.has('die_drawing'),
    isFoilsSent: kinds.has('foils'), isEmbossSent: kinds.has('emboss'),
    warnings: s.warnings,
    status: recordStatus(s.status),
    cancelReason: s.cancelReason,
    completedAt: s.completedAt,
    createdBy: s.createdBy,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
  };
};

/** A Job Sheet list row (the platform's list row) when the whole sheet is not read (pages of more than LIST_DETAILED rows) */
export const oldJobSheetRow = (r: { id: string; number: string | null; status: string; paperName: string; sheetQuantity: number; wastage: number; paperCut: number; machineName: string | null; paperSheets: number; artworkNumbers: string[]; sobNumbers: string[]; jobCardFlag: string; createdAt: Date }) => ({
  id: r.id, jobCardNo: r.number, jobSheetNo: r.number, number: r.number, paperName: r.paperName, sheetQuantity: r.sheetQuantity, jobSheetQuantity: String(r.sheetQuantity),
  totalSheet: r.paperSheets, wastage: r.wastage, paperCut: r.paperCut, machineName: r.machineName,
  artWorkDetails: r.artworkNumbers.map((n, i) => ({ artWorkNo: n, sobNo: r.sobNumbers[i] ?? r.sobNumbers[0] ?? null })),
  jobSheetStatus: r.status === 'complete' ? 'complete' : 'pending', jobCardFlag: r.jobCardFlag === 'Done' ? 'done' : 'pending', status: recordStatus(r.status), createdAt: r.createdAt,
});

/** The Job Card as the platform's JobCardService.get gives it */
export interface PlatformCard {
  id: string; number: string; status: string; companyId: string; plantId: string; sheetId: string; sheetNumber: string; sheetRevision: number; typedNumber: boolean;
  paperItemId: string; paperName: string; jobSize: string | null; machineName: string | null; sheetQuantity: number; wastage: number; paperCut: number; paperSheets: number;
  rows: JobCardRow[]; process: JobCardProcess; notes: string | null; completedAt: Date | null; cancelReason: string | null; createdBy: string | null; createdAt: Date; updatedAt: Date;
  increases: unknown[];
  /** The latest stock check (JobCardService.latestStockCheck): its result, how, remarks, the figures then, who, when */
  stockCheck?: { id: string; result: string; method: string; remarks: string | null; figures: { materials: StockLine[]; skipped: string[] }; checkedBy: string | null; checkedAt: Date } | null;
}

/** One material line as JobCardService.materials gives it */
export interface StockLine { itemId: string; itemName: string; uom: string; for: string; needed: number; issued: number; reserved: number; free: number; short: number }

/** Material lines in the current app's shortfallItems words (each line's required, available, shortfall) */
export const shortfallItemsOf = (lines: StockLine[], itemTypes?: Map<string, string>) => lines.map((x) => ({
  itemType: itemTypes?.get(x.itemId) ?? null, item: x.itemId, itemName: x.itemName, required: x.needed, available: Math.round((x.issued + x.reserved + x.free) * 1000) / 1000,
  shortfall: x.short, unit: x.uom, for: x.for,
}));

/**
 * The current app's Job Card. jobCardNo is its Job Sheet, populated (the current model's ref), carrying the card's
 * number in its jobCardNo as the current list reads it (row.jobCardNo.jobCardNo); the card's own number is jobCardNumber
 * too. jobCardStatus pending (open) / complete; a cancelled card is status 3. The platform keeps no stock statuses: the
 * material is live (verify-stock routes), so stockVerificationResult stays not_verified. mrCreated: an MR made from it
 * that is not cancelled.
 */
export const oldJobCard = (c: PlatformCard, x: ShapeExtras & { mrs?: { id: string; number: string; status: string; mrType: string }[] } = {}) => {
  const masters = mastersOf(c.rows.map((r) => r.orderId), x.orders);
  const sobOf = new Map(c.process.sobs.map((s) => [s.sobId, s]));
  const details = c.rows.map((r) => {
    const o = x.orders?.get(r.orderId);
    const s = sobOf.get(r.sobId);
    const sob: SobProcess | undefined = s ? {
      id: s.sobId, processSide: s.processSide, boxStyle: s.boxStyle, sizeInMm: s.sizeInMm, front: s.front, back: s.back,
      dieCut: !!s.finishing.dieCut, emboss: !!s.finishing.emboss, dieCutEmboss: !!s.finishing.dieCutEmboss, cutting: !!s.finishing.cutting, folding: !!s.finishing.folding,
      bindingId: (s.finishing.bindingId as string | null) ?? null, pestingId: (s.finishing.pestingId as string | null) ?? null,
      backToBackPesting: !!s.finishing.backToBackPesting, windowPesting: !!s.finishing.windowPesting, comment: (s.finishing.comment as string | null) ?? null,
    } : undefined;
    return {
      artWorkId: r.artworkId, sobNo: r.sobNumber, artWorkNo: r.artworkNumber, orderNo: r.orderNumber, artWork: o?.artworkKind ?? 'new', jobType: o?.artworkKind ?? 'new',
      clientName: r.clientName, poNo: o?.poNo ?? null, productName: r.productName, paper: o?.paperTypeName ?? null, gsm: o?.gsm ?? null, ups: r.ups,
      orderQuantity: r.orderQuantity, productionQty: r.productionQty,
      artWorkBatches: r.batches.map((b) => ({ batchId: b.batchId, batchName: b.name, orderQty: b.orderQuantity, ups: b.ups, productionQty: b.productionQty })),
      ...processOfSob(sob, x.options),
    };
  });
  const live = (x.mrs ?? []).filter((m) => m.status !== 'cancelled');
  const main = live.find((m) => m.mrType === 'job') ?? live[0] ?? null;
  return {
    id: c.id,
    jobCardNo: { _id: c.sheetId, id: c.sheetId, jobCardNo: c.number, jobSheetNo: c.sheetNumber, artWorkDetails: details },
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
    jobSheetQuantity: c.sheetQuantity,
    sheetQuantity: c.sheetQuantity,
    wastage: c.wastage,
    paperCut: c.paperCut,
    totalSheet: c.paperSheets,
    paperSheetQty: c.paperSheets,
    totalJobSheetQty: c.sheetQuantity + c.wastage,
    printingFrontSide: together(c.process.sobs.map((s) => s.front)),
    printingBackSide: together(c.process.sobs.map((s) => s.back)),
    artWorkDetails: details,
    // The stored stock check (as the current app keeps its Verify Stock result): open cards show its result
    jobCardStatus: c.status === 'complete' ? 'complete' : c.stockCheck?.result ?? 'pending',
    stockVerificationResult: c.stockCheck ? (c.stockCheck.result === 'stock_available' ? 'all_available' : 'partial_shortfall') : 'not_verified',
    shortfallItems: c.stockCheck ? shortfallItemsOf(c.stockCheck.figures.materials).filter((i) => i.shortfall > 0) : [],
    stockRemarks: c.stockCheck?.remarks ?? '',
    stockVerifiedAt: c.stockCheck?.checkedAt ?? null,
    stockVerifiedBy: c.stockCheck?.checkedBy ?? null,
    mrCreated: !!main,
    materialRequisitionId: main?.id ?? null,
    increases: c.increases,
    extraNotes: c.notes,
    status: recordStatus(c.status),
    cancelReason: c.cancelReason,
    completedAt: c.completedAt,
    createdBy: c.createdBy,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
};

/** The live material of a card (JobCardService.materials) as the current app's stock check answer (shortfallItems) */
export const oldStockCheck = (m: { materials: { itemId: string; itemName: string; uom: string; for: string; needed: number; issued: number; reserved: number; free: number; short: number }[]; skipped: string[] }, itemTypes: Map<string, string>) => {
  const shortfallItems = shortfallItemsOf(m.materials, itemTypes);
  const short = shortfallItems.filter((i) => i.shortfall > 0);
  return {
    // Words for the moment, worked out from the live figures; nothing is stored (the platform keeps no stock statuses)
    jobCardStatus: short.length ? 'stock_shortfall' : 'stock_available',
    stockVerificationResult: short.length ? 'partial_shortfall' : 'all_available',
    shortfallItems,
    skipped: m.skipped,
    message: short.length
      ? `Stock shortfall: ${short.map((i) => `${i.itemName} short by ${i.shortfall} ${i.unit}`).join('; ')}`
      : 'All materials are available in stock',
  };
};
