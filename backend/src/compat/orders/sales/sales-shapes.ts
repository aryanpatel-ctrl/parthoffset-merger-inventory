import type { PrintSide } from '../../../db/schema/sales';
import type { OrdersService } from '../../../modules/sales/orders.service';
import type { SobService } from '../../../modules/sales/sob.service';
import { oldCode } from '../../compat-shapes';
import { recordStatus } from '../orders-shared';
import { versionOf } from '../../compat-version';

/**
 * Order Received and SOB in the current app's shapes (main:backend/modules/order/models): pure, no database. The platform's
 * order and SOB with the masters they name (looked up by the controller) become the current app's documents, with its
 * field names, its populated references and its yes / no words. Ids stay UUIDs here: the controller answers through
 * mongoIds, which gives every one its legacy id.
 */

export type PlatformOrder = Awaited<ReturnType<OrdersService['get']>>;
export type PlatformSob = Awaited<ReturnType<SobService['get']>>;

/** The masters an order or SOB names, as the current app populates them (each may be missing: an old reference) */
export interface Masters {
  clients: Map<string, { id: string; code: string; name: string; mailingName?: string | null; gstin: string | null; phone: string | null; email: string | null; addresses: { id: string | null; kind: string; name?: string | null; address: string }[] }>;
  products: Map<string, { id: string; code: string; name: string; rate: number | null; gsm: number; size: string | null; categoryId: string; artwork?: string | null }>;
  categories: Map<string, { id: string; code: string; name: string; sizeDimensions?: number; paperTypeIds?: string[] }>;
  paperTypes: Map<string, { id: string; code: string | null; name: string }>;
  orderModes: Map<string, { id: string; name: string }>;
  users: Map<string, { id: string; name: string; userName: string; email: string | null }>;
  options: Map<string, { id: string; kind: string; name: string }>;
  inks: Map<string, { id: string; code: string | null; name: string }>;
}

export const emptyMasters = (): Masters => ({
  clients: new Map(), products: new Map(), categories: new Map(), paperTypes: new Map(), orderModes: new Map(), users: new Map(), options: new Map(), inks: new Map(),
});

/** A date column 'YYYY-MM-DD' as the current app's Date (midnight UTC: the same day in India) */
export const oldDate = (d: string | null | undefined): string | null => (d ? `${d}T00:00:00.000Z` : null);

const yesNo = (v: boolean) => (v ? 'yes' : 'no');

const clientRef = (m: Masters, id: string | null) => {
  if (!id) return null;
  const c = m.clients.get(id);
  if (!c) return id;
  const office = c.addresses.find((a) => a.kind === 'office');
  const factory = c.addresses.find((a) => a.kind === 'factory');
  return {
    _id: c.id, name: c.name, clientName: c.name, clientCode: c.code, mailingName: c.mailingName ?? null, gstNo: c.gstin, mobile: c.phone, companyNumber: c.phone,
    email: c.email, officeAddress: office?.address ?? null, factoryAddress: factory?.address ?? null,
  };
};

const productRef = (m: Masters, id: string | null) => {
  if (!id) return null;
  const p = m.products.get(id);
  if (!p) return id;
  return { _id: p.id, productName: p.name, productCode: p.code, rate: p.rate, gsm: p.gsm, size: p.size, category: p.categoryId, artWork: p.artwork ?? null };
};

const categoryRef = (m: Masters, id: string | null) => {
  if (!id) return null;
  const c = m.categories.get(id);
  return c ? { _id: c.id, name: c.name, code: c.code, allowedPaperTypes: c.paperTypeIds ?? [] } : id;
};

const paperTypeRef = (m: Masters, id: string | null) => {
  if (!id) return null;
  const p = m.paperTypes.get(id);
  return p ? { _id: p.id, name: p.name, paperTypeName: p.name, code: p.code } : id;
};

const orderModeRef = (m: Masters, id: string | null) => {
  if (!id) return null;
  const o = m.orderModes.get(id);
  return o ? { _id: o.id, name: o.name } : id;
};

export const userRef = (m: Masters, id: string | null) => {
  if (!id) return null;
  const u = m.users.get(id);
  return u ? { _id: u.id, name: u.name, userName: u.userName, email: u.email } : id;
};

/**
 * Where the order goes, in the current app's words: deliveryAt office / factory (one of the client's addresses, its
 * text as the order keeps it), consignee (a third party) or other (an address typed: kept as the consignee address
 * without a name)
 */
export const oldDelivery = (o: PlatformOrder, m: Masters) => {
  if (o.deliveryAddressId) {
    const kind = o.deliveryClientId ? m.clients.get(o.deliveryClientId)?.addresses.find((a) => a.id === o.deliveryAddressId)?.kind : undefined;
    return { deliveryAt: kind === 'factory' ? 'factory' : 'office', deliveryAtAddress: o.deliveryAddress ?? '' };
  }
  if (o.consigneeName) return { deliveryAt: 'consignee', deliveryAtAddress: o.consigneeAddress ?? '' };
  if (o.consigneeAddress) return { deliveryAt: 'other', deliveryAtAddress: o.consigneeAddress };
  return { deliveryAt: '', deliveryAtAddress: '' };
};

/** The order's status words: its orderReceivedStatus code (pending / complete / closed), cancelled as the record's status 3 */
const orderStatusCode = (status: string) => (status === 'cancelled' ? 'cancelled' : oldCode('order', status));

/** An order received as the current app's OrderReceived document (populated as its defaultPopulate) */
export const oldOrder = (o: PlatformOrder, m: Masters) => {
  const product = productRef(m, o.productId);
  return {
    _id: o.id,
    id: o.id,
    orderNo: o.number,
    date: oldDate(o.orderDate),
    orderMode: orderModeRef(m, o.orderModeId),
    poNo: o.poNo ?? '',
    poDate: oldDate(o.poDate),
    client: clientRef(m, o.clientId),
    product,
    products: product ? [product] : [],
    category: categoryRef(m, o.categoryId),
    paperType: paperTypeRef(m, o.paperTypeId),
    gsm: o.gsm,
    noOfBatches: o.batches.length,
    batches: o.batches.map((b) => ({ _id: b.id, batchName: b.name, productId: o.productId, qty: b.quantity, mfgDate: oldDate(b.mfgDate), expDate: oldDate(b.expDate), duration: b.duration ?? '' })),
    ...oldDelivery(o, m),
    totalQuantity: o.quantity,
    rate: o.rate,
    extraNotes: o.extraNotes ?? '',
    // The order's own Comment (TEAM's; 0309)
    comment: o.comment ?? '',
    consigneeName: o.consigneeName ?? '',
    consigneeAddress: o.consigneeAddress ?? '',
    consigneeGst: o.consigneeGstin ?? '',
    isBatchRequired: o.batchRequired ? 'true' : 'false',
    batchCreationMode: o.batchMode,
    orderReceivedStatus: orderStatusCode(o.status),
    etc: o.etcDays,
    customerPoId: o.customerPoId ?? null,
    status: recordStatus(o.status),
    artWork: o.artworkKind,
    artWorkNumber: o.artworkNumber ?? '',
    cancelReason: o.cancelReason ?? undefined,
    // ERPNext's word (Draft, To Deliver, Completed, On Hold, Closed, Cancelled), stored delivery progress and its hold
    // (report 2026-12-01 items 17, 19; owner 2026-12-01): the screen's banner and progress
    statusWord: o.statusWord,
    deliveredQty: o.deliveredQty ?? 0,
    perDelivered: o.perDelivered ?? 0,
    onHold: !!o.heldAt,
    heldAt: o.heldAt ?? null,
    holdReason: o.holdReason ?? null,
    heldBy: o.heldBy ? userRef(m, o.heldBy) : null,
    heldWithCpo: !!o.heldWithCpo,
    placeOfSupply: o.placeOfSupply,
    plantId: o.plantId,
    createdBy: userRef(m, o.createdBy),
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
    // Its version (the current app's __v), sent back by the form on save
    __v: versionOf(o.updatedAt as Date | string | null),
  };
};

/** One side's printing and its options in the current app's SOB fields (front / back) */
const oldSide = (s: PrintSide, m: Masters, side: 'Front' | 'Back') => {
  const lower = side.toLowerCase();
  return {
    [`printing${side}Side`]: {
      colors: { ...s.colors },
      pantoneInkCodes: s.pantoneInkIds.map((id) => {
        const ink = m.inks.get(id);
        return ink ? { _id: ink.id, name: ink.name, materialName: ink.name, code: ink.code } : id;
      }),
    },
    [`${lower}Coating`]: s.coatingIds.map((id) => {
      const c = m.options.get(id);
      return c ? { _id: c.id, name: c.name } : id;
    }),
    [`${lower}Lamination`]: s.laminationIds.map((id) => m.options.get(id)?.name ?? id),
    [`foils${side}Side`]: yesNo(s.foils),
    [`foils${side}SideDetails`]: s.foilsDetails,
    [`spotUv${side}Side`]: yesNo(s.spotUv),
    [`${lower}Pages`]: s.pages ?? '',
  };
};

/** One line of the SOB page's Quantity Change History (the current app's quantityLogs entry, from its Update Quantity) */
export interface QuantityLog {
  previousQuantity: number; newQuantity: number; reason: string; remark: string; updatedBy: string | null; updatedByName: string; updatedAt: string;
  batchBreakdown: { batchName: string; previousQty: number; newQty: number; action: 'added' | 'removed' | 'updated' | 'unchanged' }[];
}

/**
 * The SOB page's Quantity Change History from the order's change documents (the platform keeps the quantity on the
 * order, its every change in the order's change log): each change of its quantity or batches since the SOB was made,
 * as the current app's quantityLogs, oldest first (the page shows them newest first)
 */
/** Between an Update Quantity's reason and its remark, as the order keeps them in one reason */
export const REMARK_MARK = ' | Remark: ';
/** "Update Quantity on SOB-…: <reason> | Remark: <remark>" → its reason and remark */
const reasonAndRemark = (raw: string | null) => {
  const text = (raw ?? '').replace(/^Update Quantity on \S+: /, '');
  const at = text.indexOf(REMARK_MARK);
  return at < 0 ? { reason: text, remark: '' } : { reason: text.slice(0, at), remark: text.slice(at + REMARK_MARK.length) };
};

export const quantityLogsOf = (
  history: { changes: unknown; reason: string | null; userId: string | null; at: Date }[], since: Date, nameOf: (userId: string | null) => string,
): QuantityLog[] => history.filter((h) => h.at >= since).flatMap((h) => {
  const changes = (Array.isArray(h.changes) ? h.changes : []) as { field: string; from: unknown; to: unknown }[];
  const quantity = changes.find((c) => c.field === 'quantity');
  const batches = changes.find((c) => c.field === 'batches');
  if (!quantity && !batches) return [];
  type Line = { id?: string | null; name: string; quantity: number };
  const before = (Array.isArray(batches?.from) ? batches.from : []) as Line[];
  const after = (Array.isArray(batches?.to) ? batches.to : []) as Line[];
  // A batch is the same one by its id (a new one has none yet in the change: by its name)
  const same = (a: Line, b: Line) => (a.id && b.id ? a.id === b.id : a.name === b.name);
  const sum = (lines: Line[]) => lines.reduce((t, b) => t + Number(b.quantity || 0), 0);
  const batchBreakdown: QuantityLog['batchBreakdown'] = batches ? [
    ...after.map((b) => {
      const was = before.find((x) => same(x, b));
      return { batchName: b.name, previousQty: was ? Number(was.quantity) : 0, newQty: Number(b.quantity), action: !was ? 'added' as const : Number(was.quantity) === Number(b.quantity) ? 'unchanged' as const : 'updated' as const };
    }),
    ...before.filter((x) => !after.some((b) => same(x, b))).map((x) => ({ batchName: x.name, previousQty: Number(x.quantity), newQty: 0, action: 'removed' as const })),
  ] : [];
  return [{
    previousQuantity: quantity ? Number(quantity.from) : sum(before), newQuantity: quantity ? Number(quantity.to) : sum(after), batchBreakdown,
    ...reasonAndRemark(h.reason), updatedBy: h.userId, updatedByName: nameOf(h.userId), updatedAt: h.at.toISOString(),
  }];
});

/** The SOB form's Process Selection Change History entry, as its table reads it ("Category: values" lines before and after) */
export interface ProcessLog { processName: string; action: string; reason: string; otherReasonText: string; previousSelection: string[]; newSelection: string[]; updatedByName: string; updatedAt: string }

const PROCESS_LABELS: Record<string, string> = {
  sizeInMm: 'Size', boxStyle: 'Box style', labelType: 'Label type', boxStyleId: 'Box style', labelTypeId: 'Label type', boardDirection: 'Board direction', processSide: 'Process side', dieCut: 'Die cut', emboss: 'Emboss',
  embossTypeIds: 'Emboss type', dieCutEmboss: 'Die cut emboss', cutting: 'Cutting', folding: 'Folding', bindingId: 'Binding', bindingIds: 'Binding', pestingId: 'Pesting',
  backToBackPesting: 'Back to back pesting', windowPesting: 'Window pesting', otherOperations: 'Other processes',
};

/** The fields that keep one Process Option by id (box style and label type: by name in changes made before 2026-11-30) */
const OPTION_ID_FIELDS = ['bindingId', 'pestingId', 'boxStyleId', 'labelTypeId'];

/** One field's value as the table's lines; ids by their names (`nameOf`) */
const processLines = (field: string, value: unknown, nameOf: (id: string) => string): string[] => {
  if (field === 'front' || field === 'back') {
    const side = (value ?? {}) as Partial<PrintSide>;
    const at = field === 'front' ? 'Front' : 'Back';
    const c = side.colors ?? { c: false, m: false, y: false, k: false, pantone: false };
    const colors = [c.c && 'C', c.m && 'M', c.y && 'Y', c.k && 'K', c.pantone && 'Pantone'].filter(Boolean);
    return [
      `${at} printing: ${colors.join(', ') || 'none'}`,
      `${at} Pantone inks: ${(side.pantoneInkIds ?? []).map(nameOf).join(', ') || 'none'}`,
      `${at} coating: ${(side.coatingIds ?? []).map(nameOf).join(', ') || 'none'}`,
      `${at} lamination: ${(side.laminationIds ?? []).map(nameOf).join(', ') || 'none'}`,
      `${at} foils: ${side.foils ? (side.foilsDetails ?? []).join(', ') || 'yes' : 'no'}`,
      `${at} spot UV: ${side.spotUv ? 'yes' : 'no'}`,
    ];
  }
  const label = PROCESS_LABELS[field];
  if (!label) return [];
  if (typeof value === 'boolean') return [`${label}: ${value ? 'yes' : 'no'}`];
  if (Array.isArray(value)) return [`${label}: ${value.map((v) => (field === 'embossTypeIds' ? nameOf(String(v)) : String(v))).join(', ') || 'none'}`];
  if (OPTION_ID_FIELDS.includes(field)) return [`${label}: ${value ? nameOf(String(value)) : 'none'}`];
  return [`${label}: ${value === null || value === undefined || value === '' ? 'none' : String(value)}`];
};

/**
 * The SOB's own process changes after its approval (each with its reason, from its change log), as the form's Process
 * Selection Change History shows them: kept on the server, so they are there after a reload
 */
export const processLogsOf = (
  history: { action: string; changes: unknown; reason: string | null; userId: string | null; at: Date }[], nameOf: (id: string) => string, personOf: (userId: string | null) => string,
): ProcessLog[] => history.filter((h) => h.action === 'update' && h.reason).flatMap((h) => {
  const changes = ((Array.isArray(h.changes) ? h.changes : []) as { field: string; from: unknown; to: unknown }[]).filter((c) => c.field === 'front' || c.field === 'back' || PROCESS_LABELS[c.field]);
  if (!changes.length) return [];
  return [{
    processName: 'Process Selection Updated', action: 'Updated', reason: h.reason ?? '', otherReasonText: '',
    previousSelection: changes.flatMap((c) => processLines(c.field, c.from, nameOf)), newSelection: changes.flatMap((c) => processLines(c.field, c.to, nameOf)),
    updatedByName: personOf(h.userId), updatedAt: h.at.toISOString(),
  }];
});

/** The ids a SOB's change log names (options, inks): to look their names up once */
export const processLogIds = (history: { changes: unknown }[]): string[] => [...new Set(history.flatMap((h) => ((Array.isArray(h.changes) ? h.changes : []) as { field: string; from: unknown; to: unknown }[]).flatMap((c) => [c.from, c.to].flatMap((v) => {
  if (c.field === 'front' || c.field === 'back') {
    const side = (v ?? {}) as Partial<PrintSide>;
    return [...(side.pantoneInkIds ?? []), ...(side.coatingIds ?? []), ...(side.laminationIds ?? [])];
  }
  if (c.field === 'embossTypeIds' && Array.isArray(v)) return v.map(String);
  if (OPTION_ID_FIELDS.includes(c.field) && typeof v === 'string') return [v];
  return [];
}))))];

/** An SOB as the current app's SalesOrderBooking document: its process, and its order's figures as it copied them */
export const oldSob = (s: PlatformSob, m: Masters, quantityLogs: QuantityLog[] = [], processSelectionLogs: ProcessLog[] = []) => {
  const o = s.order;
  const order = oldOrder(o, m);
  return {
    _id: s.id,
    id: s.id,
    sobNo: s.number,
    orderNo: o.number,
    date: order.date,
    orderMode: order.orderMode,
    poNo: order.poNo,
    poDate: order.poDate,
    client: order.client,
    gsm: o.gsm,
    product: order.product,
    products: order.products,
    totalQuantity: o.quantity,
    paperType: order.paperType,
    category: order.category,
    boxStyle: s.boxStyle ?? '',
    type: s.labelType ?? '',
    boardDirection: s.boardDirection ?? '',
    processSide: s.processSide ?? '',
    artWork: o.artworkKind,
    referenceId: s.referenceId ?? '',
    artWorkNumber: o.artworkNumber ?? '',
    rate: o.rate,
    sizeInMm: s.sizeInMm ?? '',
    ...oldSide(s.front, m, 'Front'),
    ...oldSide(s.back, m, 'Back'),
    dieCut: yesNo(s.dieCut),
    // Its emboss types by name, as the form keeps them ("Brand Name, Picture"); an emboss with none named: yes
    emboss: s.emboss && (s.embossTypeIds ?? []).length ? (s.embossTypeIds ?? []).map((id) => m.options.get(id)?.name ?? id).join(', ') : yesNo(s.emboss),
    dieCutEmboss: yesNo(s.dieCutEmboss),
    cutting: yesNo(s.cutting),
    folding: yesNo(s.folding),
    binding: (s.bindingIds?.length ? s.bindingIds : s.bindingId ? [s.bindingId] : []).map((b) => m.options.get(b)?.name ?? '').filter(Boolean).join(', '),
    pesting: s.pestingId ? (m.options.get(s.pestingId)?.name ?? '') : '',
    backToBackPesting: yesNo(s.backToBackPesting),
    windowPesting: yesNo(s.windowPesting),
    otherOperations: s.otherOperations ?? [],
    deliveryAt: order.deliveryAt,
    deliveryAtAddress: order.deliveryAtAddress,
    extraNotes: order.extraNotes,
    comment: s.comment ?? '',
    consigneeName: order.consigneeName,
    consigneeAddress: order.consigneeAddress,
    consigneeGst: order.consigneeGst,
    isBatchRequired: order.isBatchRequired,
    noOfBatches: order.noOfBatches,
    batches: order.batches,
    // The order's, read-only on the SOB page (the team's SOB form, production 2026-10-29)
    etc: order.etc,
    batchCreationMode: order.batchCreationMode,
    salesOrderBookingStatus: s.status === 'cancelled' ? 'cancelled' : oldCode('sob', s.status),
    completedAt: s.completedAt,
    orderReceivedId: {
      _id: o.id, orderNo: o.number, orderReceivedStatus: order.orderReceivedStatus, paperType: order.paperType, category: order.category, client: order.client,
      product: order.product, rate: o.rate, poDate: order.poDate, extraNotes: order.extraNotes, createdBy: order.createdBy,
      etc: order.etc, isBatchRequired: order.isBatchRequired, batches: order.batches, batchCreationMode: order.batchCreationMode,
    },
    // The current app's Update Quantity log: from the order's change log (quantityLogsOf), on the SOB page
    quantityLogs,
    // Its process changes after approval, from its own change log (processLogsOf)
    processSelectionLogs,
    status: recordStatus(s.status),
    cancelReason: s.cancelReason ?? undefined,
    placeOfSupply: s.placeOfSupply,
    plantId: s.plantId,
    createdBy: userRef(m, s.createdBy),
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    __v: versionOf(s.updatedAt as Date | string | null),
  };
};

/** The ids of the masters an order names (to look them up once for a whole page) */
export const orderMasterIds = (o: PlatformOrder) => ({
  clients: [o.clientId, o.deliveryClientId].filter(Boolean) as string[],
  products: [o.productId],
  categories: [o.categoryId],
  paperTypes: o.paperTypeId ? [o.paperTypeId] : [],
  orderModes: [o.orderModeId],
  users: o.createdBy ? [o.createdBy] : [],
  options: [] as string[],
  inks: [] as string[],
});

/** The same for an SOB: its order's and its process options and inks */
export const sobMasterIds = (s: PlatformSob) => {
  const ids = orderMasterIds(s.order);
  const sides = [s.front, s.back];
  return {
    ...ids,
    users: [...ids.users, ...(s.createdBy ? [s.createdBy] : [])],
    options: [...sides.flatMap((x) => [...x.coatingIds, ...x.laminationIds]), ...(s.bindingId ? [s.bindingId] : []), ...(s.bindingIds ?? []), ...(s.pestingId ? [s.pestingId] : []), ...(s.embossTypeIds ?? [])],
    inks: sides.flatMap((x) => x.pantoneInkIds),
  };
};
