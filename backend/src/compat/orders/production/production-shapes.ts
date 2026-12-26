import type { PrintSide } from '../../../db/schema/sales';
import { oldCode } from '../../compat-shapes';
import { recordStatus } from '../orders-shared';
import type { OrderNames, PaperFacts } from './production-lookups';
import { sizeText } from './production-lookups';
import { versionOf } from '../../compat-version';

/**
 * The current app's Job Sheet (JobSheetPreparation) document, from the platform's (pure: no database). Field names as
 * main:backend/modules/production/models/jobSheetPreparation.model.js; ids stay platform UUIDs here and become legacy ids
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
 * The current app's Job Sheet. Its "Job Sheet No" (jobCardNo, typed on the form) is the sheet's own number, kept as typed
 * (261030-A: what the job's PDF prints; owner 2026-11-04), and its Job Card takes it. jobSheetStatus pending / complete (a cancelled sheet:
 * status 3, as the current list's Cancel).
 * `stepKinds`: the process step kinds already made from the sheet (isPrintingPlateSent …).
 */
export const oldJobSheet = (s: PlatformSheet, x: ShapeExtras & {
  stepKinds?: string[];
  // Who made it, by name (the form's Created By; a bare id shows as "-")
  createdBy?: { _id: string; name: string } | null;
  processSteps?: { kind: string; label: string; steps: { id: string; number: string | null; status: string }[] }[];
} = {}) => {
  const kinds = new Set(x.stepKinds ?? []);
  const masters = mastersOf(s.rows.map((r) => r.orderId), x.orders);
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
    createdBy: x.createdBy ?? s.createdBy,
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
  r: { id: string; number: string | null; status: string; paperName: string; sheetQuantity: number; wastage: number; paperCut: number; machineName: string | null; paperSheets: number; artworkNumbers: string[]; sobNumbers: string[]; createdAt: Date },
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
  jobSheetStatus: r.status === 'complete' ? 'complete' : 'pending', status: recordStatus(r.status), createdAt: r.createdAt,
});
