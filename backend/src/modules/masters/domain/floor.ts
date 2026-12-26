import { DomainError } from '../../../core/domain-error';

/**
 * The shop floor's own masters (manufacturing spec, M0): the reasons an entry gives (waste, downtime, a QC reject, a
 * job closed short, a reprint), the shifts a plant runs, and its people (no login: decision 11). Rules only, no
 * database.
 */
export const REASON_KINDS = {
  waste: 'Waste',
  downtime: 'Downtime',
  qc_reject: 'QC reject',
  // Owner 2026-12-26: whose the sheets in-process QC rejected are (the decision on a rejected lot, 0347)
  qc_cause: 'QC rejection cause',
  extra_material: 'Why more material',
  close_short: 'Close short',
  // Owner 2026-12-26: why a running job is stopped for good (Work Order › Stop job, 0356)
  job_stop: 'Job stopped',
  reprint: 'Reprint',
  grn_reject: 'GRN QC reject',
  // Owner 2026-11-21: the lists that were typed in code, each now a kind of this master
  rate_change: 'Rate change',
  gsm_change: 'GSM change',
  stock_adjustment: 'Stock adjustment',
  grn_variance: 'GRN quantity difference',
  mr_purpose: 'Advance purchase purpose',
  mr_supplementary: 'Supplementary MR',
  order_close: 'Pending quantity set to 0',
  quantity_change: 'Quantity change',
  process_change: 'SOB process change',
  artwork_change: 'ArtWork change',
  approval_cancel: 'ArtWork approval taken back',
  step_edit: 'Process step change',
  die_drawing_change: 'Die drawing change',
  extra_plate: 'Extra plate',
  record_cancel: 'Cancel a record',
  // Owner 2026-11-22: why finished goods are written off (Rejected Goods)
  fg_write_off: 'Finished goods write-off',
  // Owner 2026-11-22: why a customer sent pieces back (Customer Return)
  customer_return: 'Customer return',
  // Owner 2026-11-23: why a reviewer approves less than an MR line asks (the Review line's Stock ▸)
  mr_cut: 'Approved less than asked',
  // Owner 2026-11-23: why another paper of the same Paper Type is used (Review › Stock ▸)
  paper_alternative: 'Other paper used',
  // Owner 2026-11-23: why incoming material promised to another job is taken for this one (Review › Stock ▸)
  supply_reassign: 'Incoming material taken',
  // Lists that were typed in code, now the factory's own (each starts with the list the code had)
  floor_role: 'Employee role',
  // Owner 2026-12-01 (report item 10): a machine's plate type and an offset die's type, from a master (0215)
  plate_type: 'Plate type',
  die_type: 'Die type',
  transport_mode: 'Mode of transport',
  // The return lists that were fixed words in the code (audit 2026-11-30): the codes are steps the platform acts on
  // (fixed-reasons FIXED_REASON_KINDS); their words, and whether a choice is offered, are the factory's
  return_decision: "Supplier's decision on a return",
  return_disposition: 'Cancelled return: rejected goods',
  issue_return_target: 'Material return: back to',
  qc_status: 'GRN line QC result',
  issue_type: 'Material issue: full or part',
  return_type: 'Purchase return type',
  debit_note_type: 'Debit note type',
} as const;
/** The GRN QC's ten reject reasons built in (lower-case codes, as a GRN line keeps them); a company's own replace them */
export const GRN_REJECT_BUILT_IN: Record<string, string> = {
  gsm_not_matching: 'GSM not matching', size_incorrect: 'Size incorrect', physical_damage: 'Physical damage', wrong_shade: 'Wrong shade / colour',
  moisture_high: 'Moisture content high', poor_surface: 'Poor surface quality', wrong_brand: 'Wrong brand', expired: 'Expired',
  quantity_mismatch: 'Quantity mismatch', other: 'Other',
};
export type ReasonKind = keyof typeof REASON_KINDS;
/** The documents a reason may be limited to (a cancel reason, an extra plate's): its "For documents" (owner 2026-11-21) */
export const REASON_DOCUMENTS: { value: string; label: string }[] = [
  { value: 'orderReceived', label: 'Order' }, { value: 'salesOrderBooking', label: 'SOB' }, { value: 'artWork', label: 'ArtWork' },
  { value: 'jobSheetPreparation', label: 'Job Sheet' }, { value: 'jobCardGenerate', label: 'Work Order' }, { value: 'printingPlate', label: 'Printing plate' },
  { value: 'coatingPlate', label: 'Coating plate' }, { value: 'materialRequisition', label: 'Material Request' }, { value: 'purchaseOrder', label: 'Purchase Order' },
  { value: 'vendorRFQ', label: 'RFQ' }, { value: 'grn', label: 'GRN' }, { value: 'materialIssue', label: 'Material Issue' },
  { value: 'stockAdjustment', label: 'Stock Adjustment' }, { value: 'jobWorkChallan', label: 'Job Work Challan' }, { value: 'inventoryAudit', label: 'Stock count' },
  // The masters' deactivation (owner 2026-11-22)
  { value: 'user', label: 'User' }, { value: 'inkAndChemical', label: 'Ink And Chemical' }, { value: 'paper', label: 'Paper' }, { value: 'category', label: 'Category' }, { value: 'paperType', label: 'Paper Type' }, { value: 'machine', label: 'Machine' }, { value: 'product', label: 'Product' }, { value: 'client', label: 'Client' }, { value: 'vendor', label: 'Vendor' }, { value: 'supplier', label: 'Supplier' }, { value: 'department', label: 'Department' }, { value: 'designation', label: 'Designation' },
  { value: 'offsetDie', label: 'Offset Die' }, { value: 'embossBlock', label: 'Emboss Block' }, { value: 'foilsBlock', label: 'Foils Block' },
  { value: 'processOption', label: 'Process Option' }, { value: 'tool', label: 'Tool' }, { value: 'otherMaterial', label: 'Other Material' },
  { value: 'floorPerson', label: 'Employee' }, { value: 'shift', label: 'Shift' }, { value: 'processType', label: 'Process' }, { value: 'routing', label: 'Process Route' },
  { value: 'default', label: 'Any other document' },
];
export const REASON_KIND_LIST = Object.keys(REASON_KINDS) as ReasonKind[];

/** A reason kind, in our words (qc_reject) or spaced ("QC reject", "close-short") */
export const reasonKindOf = (value: unknown): ReasonKind => {
  const v = typeof value === 'string' ? value.trim().toLowerCase().replace(/[-\s]+/g, '_') : '';
  if (!(v in REASON_KINDS)) throw new DomainError(`A reason is for one of: ${REASON_KIND_LIST.join(', ')}${value ? ` (not ${String(value)})` : ''}`, 422);
  return v as ReasonKind;
};

/** A reason's code: capitals, digits, - or _, up to 20 ("PAPER-TEAR"), as the entries and reports show it */
export const reasonCodeOf = (value: unknown): string => {
  const v = typeof value === 'string' ? value.trim().toUpperCase().replace(/\s+/g, '_') : '';
  if (!/^[A-Z0-9][A-Z0-9_-]{0,19}$/.test(v)) throw new DomainError('A reason\'s code: capital letters, digits, - or _, up to 20 characters', 422);
  return v;
};

/** A time of day as "HH:MM", 00:00 to 23:59 ("6:00", "06:00", "18:30:00" taken) */
export const timeOfDayOf = (value: unknown, what: string): string => {
  const m = typeof value === 'string' ? /^\s*(\d{1,2}):(\d{2})(?::00)?\s*$/.exec(value) : null;
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new DomainError(`${what} is a time of day, HH:MM (00:00 to 23:59)`, 422);
  return `${m[1].padStart(2, '0')}:${m[2]}`;
};

const minutesOfDay = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * A shift's times: it starts and ends at different times; one ending at or before its start runs past midnight (a
 * night shift, whose entries take the day it started: E7). Its length in hours
 */
export const shiftTimesOf = (start: unknown, end: unknown) => {
  const startsAt = timeOfDayOf(start, 'The start');
  const endsAt = timeOfDayOf(end, 'The end');
  if (startsAt === endsAt) throw new DomainError('A shift ends at another time than it starts', 422);
  const crossesMidnight = minutesOfDay(endsAt) < minutesOfDay(startsAt);
  const hours = Math.round(((minutesOfDay(endsAt) - minutesOfDay(startsAt) + (crossesMidnight ? 1440 : 0)) / 60) * 100) / 100;
  return { startsAt, endsAt, crossesMidnight, hours };
};
