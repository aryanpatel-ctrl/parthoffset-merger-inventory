import { DEFAULT_TIME_ZONE } from '../../../common/local-dates';
import type { DispatchService } from '../../../modules/dispatch/dispatch.service';
import type { ShippingLabelService } from '../../../modules/dispatch/shipping-label.service';
import { recordStatus } from '../orders-shared';

/**
 * Dispatches and shipping labels in the current app's shapes (main:backend/modules/dispatch/models/dispatch.model.js,
 * main:backend/modules/shippingLabel/models/shippingLabel.model.js), pure: the platform's answer in, the old document out.
 * Ids stay UUIDs here: the controller answers through mongoIds (legacy ids).
 */

type Dispatch = Awaited<ReturnType<DispatchService['get']>>;
type Label = Awaited<ReturnType<ShippingLabelService['get']>>;

/** The current app keeps empty text as '' (its schema defaults), the platform as null */
const text = (v: string | null | undefined): string => v ?? '';

/**
 * A dispatch as the current app's Dispatch document: the client by name, the challan header as typed, the lines with
 * their SOB number, product, batch name and the figures each kept (ordered, produced, already dispatched, balance,
 * status); `orderTotalQty` and `orderNo` as the current app's list adds them (the order's whole quantity, its number).
 * Record status 1, or 3 once cancelled (isDeleted too); dispatchStatus: the platform's (draft, dispatched, cancelled).
 */
export const oldDispatch = (d: Dispatch, orderQuantity: (orderId: string) => number | null, orderPo: (orderId: string) => string | null = () => null, orderProduct: (orderId: string) => string | null = () => null) => ({
  id: d.id,
  number: d.number,
  challanNo: d.challanNo ?? '',
  // Given by the Delivery challan series (none typed; report 2026-12-01 item 16)
  challanFromSeries: !!d.challanFromSeries,
  challanDate: d.challanDate,
  dispatchType: d.dispatchType ?? 'standard',
  client: d.clientName,
  clientId: d.clientId,
  poNo: text(d.poNo),
  shipToAddress: text(d.shipToAddress),
  transporter: text(d.transporter),
  lrDocketNo: text(d.lrDocketNo),
  vehicleNo: text(d.vehicleNo),
  eWayBillNo: text(d.eWayBillNo),
  boxesCount: d.boxesCount,
  grossWeight: d.grossWeight,
  lines: d.lines.map((l) => ({
    id: l.id,
    sobNo: text(l.sobNo),
    productName: text(l.productName),
    batchNo: text(l.batchNo),
    ordered: l.ordered,
    produced: l.produced,
    alreadyDisp: l.alreadyDisp,
    balance: l.balance,
    dispatchQty: l.dispatchQty,
    uom: l.uom,
    status: l.status,
    source: '',
    orderId: l.orderId,
    orderNo: l.orderNo,
    orderTotalQty: orderQuantity(l.orderId),
    // The order's own PO number (the list shows it before the one typed on the challan)
    orderPoNo: text(orderPo(l.orderId)),
    // Its SOB's product as the master names it now (the list groups by it; it read every SOB to find it)
    sobProductName: l.sobNo ? text(orderProduct(l.orderId)) : '',
    // What submitted Packing Slips packed of it (ERPNext: Delivery Note Item › Packed Qty)
    packedQty: l.packedQty,
    // Its delivery (owner 2026-12-21): damaged and short on arrival
    damagedQty: l.damagedQty,
    shortQty: l.shortQty,
  })),
  // The invoice made for it in the accounts software, and its delivery (proof of delivery)
  invoiceNo: d.invoiceNo ?? null,
  invoiceDate: d.invoiceDate ?? null,
  deliveredAt: d.deliveredAt ?? null,
  receivedBy: d.receivedBy ?? null,
  totalQty: d.totalQty,
  plantId: d.plantId,
  plantName: d.plantName,
  status: recordStatus(d.status),
  dispatchStatus: d.status,
  isDeleted: d.status === 'cancelled',
  cancelReason: d.cancelReason ?? null,
  dispatchedAt: d.dispatchedAt ?? null,
  createdBy: d.createdBy,
  createdAt: d.createdAt,
  updatedAt: d.updatedAt,
});

/** A shipping label as the current app's: quantity as text (its form trims it), empty text as '', status 1 / 2 (deleted) */
export const oldLabel = (l: Label, createdBy: { id: string; name: string; userName: string } | null = null) => ({
  id: l.id,
  // Its client and product by id (owner 2026-11-21), beside the names as printed
  client: l.clientId ?? null, product: l.productId ?? null,
  companyName: l.companyName,
  senderCompanyName: l.senderCompanyName,
  contact: text(l.contact),
  productName: l.productName,
  packing: l.packing,
  quantity: String(l.quantity),
  nos: l.nos,
  bundle: l.bundle,
  shipperDimension: text(l.shipperDimension),
  netWt: text(l.netWt),
  grossWt: text(l.grossWt),
  shippingAddress: l.shippingAddress,
  deliveryAtType: text(l.deliveryAtType) || 'office',
  consigneeName: text(l.consigneeName),
  consigneeAddress: text(l.consigneeAddress),
  consigneeGst: text(l.consigneeGst),
  billingAddress: l.billingAddress,
  totalBoxes: l.totalBoxes,
  partialShipperHandling: text(l.partialShipperHandling),
  status: l.status,
  dispatchId: l.dispatchId,
  dispatchLineId: l.dispatchLineId,
  dispatchNumber: l.dispatchNumber,
  plantId: l.plantId,
  createdBy: createdBy ? { id: createdBy.id, name: createdBy.name, userName: createdBy.userName } : l.createdBy,
  createdAt: l.createdAt,
  updatedAt: l.updatedAt,
});

/** A row of the platform's label list in the current list's shape (the columns the Shipping Labels screen shows) */
export const oldLabelRow = (r: { id: string; companyName: string; contact: string | null; productName: string; packing: string; quantity: number; totalBoxes: number; dispatchId: string | null; plantId: string; status: number; createdBy: string | null; createdAt: Date }) => ({
  ...r,
  contact: text(r.contact),
  quantity: String(r.quantity),
});

/**
 * The current list's `status` (records: 1 live, 2 deleted, 3 cancelled; none / all: not deleted) as the platform
 * dispatch list's statuses: draft and dispatched, or cancelled; 0 (inactive): no dispatch is
 */
export const dispatchStatuses = (status: string | undefined): string => {
  const s = String(status ?? '').trim().toLowerCase();
  if (s === '2' || s === '3' || s === 'deleted' || s === 'cancelled') return 'cancelled';
  if (s === '0' || s === 'inactive') return 'inactive';
  return 'draft,dispatched';
};

/** The same for the label list: active (default), deleted, or none (0) */
export const labelStatus = (status: string | undefined): 'active' | 'deleted' | 'none' => {
  const s = String(status ?? '').trim().toLowerCase();
  if (s === '2' || s === 'deleted') return 'deleted';
  if (s === '0' || s === '3') return 'none';
  return 'active';
};

/** A challan date as the platform takes it ('YYYY-MM-DD'): an ISO instant (the form's fallback) as its day in India */
export const challanDayOf = (value: unknown): unknown => {
  if (typeof value !== 'string' || !value.trim()) return value;
  const v = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const at = new Date(v);
  return Number.isNaN(at.getTime()) ? v : at.toLocaleDateString('en-CA', { timeZone: DEFAULT_TIME_ZONE });
};

/** A whole number from the form (it sends Number(…) || 0, or a numeric text) */
export const numberOf = (value: unknown): unknown => (typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value)) ? Number(value) : value);
