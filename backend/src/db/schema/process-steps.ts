import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, jsonb, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { artworks, type CorrectionRevision } from './artwork';
import { tenants, users } from './core';
import { documents } from './documents';
import { suppliers } from './masters';
import { plants } from './org';
import { jobSheets } from './production';
import { processOptions } from './order-masters';
import { machines, tools } from './production-masters';
import { ordersReceived, salesOrderBookings } from './sales';

export type PlateColour = 'c' | 'm' | 'y' | 'k' | 'pantone';
/** One extra printing plate: on which side, for which colour, what about it and why (the current app's extraPlateEntries) */
/**
 * One extra printing plate line: on which side, for which colour, how many (the old team's typed quantity per colour, 1
 * when none; a Pantone line counts its inks), the Pantone inks chosen, what about it and why (extraPlateEntries)
 */
export interface ExtraPlate { date: string; designerId: string | null; side: 'front' | 'back'; colour: PlateColour; qty?: number; inkIds?: string[]; detail: string | null; reason: string }
/** Extra coating plates made on a day, and why */
/** One coating's plates on a Coating Plate step */
export interface CoatingPlateLine { id: string; name: string; plates: number }
export interface ExtraCoatingPlates { date: string; designerId: string | null; count: number; reason: string }
/**
 * The team's mode of a foils side or an emboss step (the current app's New / Repeat; owner decision 2026-10-31): a new
 * block is made, or one made before is reused (the step's tool, when one exists)
 */
export type StepMode = 'new' | 'repeat';
/** A die drawing's type, as the current app's die drawing (its Type): auto or manual (owner decision 2026-10-31) */
export type DrawingType = 'auto' | 'manual' | 'repeat';
export interface FoilSide { on: boolean; colours: string[]; description: string | null; mode: StepMode }

/**
 * What each kind of step keeps of its own (the rest is the Job Sheet's, read with it, and frozen in each round sent).
 * A step saved before the modes and the die drawing's type existed has none: read as new / auto (normalDetails)
 */
export type StepDetails =
  | { kind: 'printing_plate'; frontPlates: number; backPlates: number; extras: ExtraPlate[] }
  // coatings: each coating of the sheet that needs its own plate (Master › Process Options: Drip Off, UV Matte …) and its
  // plates (1-9, asked on Move to Process); plates: their sum. Steps made before 2026-12-21 have none (plates alone)
  | { kind: 'coating_plate'; plates: number; colourCode: string | null; extras: ExtraCoatingPlates[]; coatings?: CoatingPlateLine[] }
  // drawingType repeat: the die of an earlier job (its reference) is used again, nothing is sent (the old team's Repeat)
  | { kind: 'die_drawing'; reference: string | null; revisions: CorrectionRevision[]; drawingType: DrawingType }
  // reference: the earlier job a repeat block is from (the old team's Reference, e.g. 250610-B)
  | { kind: 'foils'; front: FoilSide; back: FoilSide; reference?: string | null }
  | { kind: 'emboss'; description: string | null; mode: StepMode; types?: string[]; reference?: string | null };

/**
 * Process steps (doc type PS, PS-{YYYY}-{####}): the five preparations a Job Sheet may need before it is printed, in
 * one document type (the current app's five Process Approval screens): printing plate, coating plate (a coating that
 * needs its own plate) and die drawing, one per sheet; foils and emboss, one per ArtWork on the sheet that has them.
 * Made from the sheet ("send to process approval"), one open per sheet, kind (and ArtWork): checked with the sheet
 * locked. Sent to a tooling vendor (rounds), answered on the vendor's tracking page, finished (done; a die drawing
 * approved by the designer), or a reusable tool reused. Number, status and flow are in the document registry.
 */
export const processSteps = pgTable('process_steps', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  // printing_plate / coating_plate / die_drawing / foils / emboss
  kind: text('kind').notNull(),
  sheetId: uuid('sheet_id').notNull(),
  // Foils and emboss: the ArtWork on the sheet it is for, with its SOB and order
  artworkId: uuid('artwork_id'),
  sobId: uuid('sob_id'),
  orderId: uuid('order_id'),
  // One foils / emboss entry of several sheets' steps (0329): its main step (the main's own is its id); null: on its own
  groupId: uuid('group_id'),
  // A coating plate step's coating (one step per coating that needs a plate, 0329); older steps have none
  coatingId: uuid('coating_id'),
  // The vendor it goes to (the last one sent), the machine a plate is for, the designer
  supplierId: uuid('supplier_id'),
  machineId: uuid('machine_id'),
  designerId: uuid('designer_id'),
  details: jsonb('details').$type<StepDetails>().notNull(),
  // The tool reused (status reused), or registered from this step once done / approved
  toolId: uuid('tool_id'),
  // The last file and requirements sent (each round keeps its own)
  fileUrl: text('file_url'),
  fileName: text('file_name'),
  requirements: text('requirements'),
  // 0 until it is first sent
  currentRound: integer('current_round').notNull().default(0),
  // The QC stage after Received (owner 2026-12-26: Details > Sent > Received > QC > Ready): waiting once received, passed
  // when checked (its tool Ready); null before it is received, and for steps received before the stage (Ready)
  qcState: text('qc_state'),
  cancelReason: text('cancel_reason'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('process_steps_tenant_id').on(t.tenantId, t.id),
  index('process_steps_sheet').on(t.tenantId, t.sheetId, t.kind),
  index('process_steps_tool').on(t.tenantId, t.toolId),
  index('process_steps_artwork').on(t.tenantId, t.artworkId),
  check('process_steps_kind', sql`${t.kind} in ('printing_plate', 'coating_plate', 'die_drawing', 'foils', 'emboss')`),
  check('process_steps_artwork', sql`(${t.kind} in ('foils', 'emboss')) = (${t.artworkId} is not null)`),
  check('process_steps_round', sql`${t.currentRound} >= 0`),
  check('process_steps_qc_state', sql`${t.qcState} is null or ${t.qcState} in ('waiting', 'passed')`),
  check('process_steps_group_kinds', sql`${t.groupId} is null or ${t.kind} in ('foils', 'emboss')`),
  check('process_steps_coating_kind', sql`${t.coatingId} is null or ${t.kind} = 'coating_plate'`),
  index('process_steps_group_fk_idx').on(t.tenantId, t.groupId),
  index('process_steps_coating_fk_idx').on(t.tenantId, t.coatingId),
  foreignKey({ name: 'process_steps_group_fk', columns: [t.tenantId, t.groupId], foreignColumns: [t.tenantId, t.id] }),
  foreignKey({ name: 'process_steps_coating_fk', columns: [t.tenantId, t.coatingId], foreignColumns: [processOptions.tenantId, processOptions.id] }),
  foreignKey({ name: 'process_steps_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'process_steps_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'process_steps_sheet_fk', columns: [t.tenantId, t.sheetId], foreignColumns: [jobSheets.tenantId, jobSheets.id] }),
  foreignKey({ name: 'process_steps_artwork_fk', columns: [t.tenantId, t.artworkId], foreignColumns: [artworks.tenantId, artworks.id] }),
  foreignKey({ name: 'process_steps_sob_fk', columns: [t.tenantId, t.sobId], foreignColumns: [salesOrderBookings.tenantId, salesOrderBookings.id] }),
  foreignKey({ name: 'process_steps_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
  foreignKey({ name: 'process_steps_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'process_steps_machine_fk', columns: [t.tenantId, t.machineId], foreignColumns: [machines.tenantId, machines.id] }),
  foreignKey({ name: 'process_steps_designer_fk', columns: [t.tenantId, t.designerId], foreignColumns: [users.tenantId, users.id] }),
  foreignKey({ name: 'process_steps_tool_fk', columns: [t.tenantId, t.toolId], foreignColumns: [tools.tenantId, tools.id] }),
]);

/** What a round sent is: the sheet, its rows and the step's details at that moment (point in time) */
export interface RoundSnapshot {
  kind: string;
  sheetNumber: string;
  jobSize: string | null;
  paperName: string;
  sheetQuantity: number;
  machine: { name: string; plateType: string | null; plateLengthMm: number | null; plateWidthMm: number | null; gripperMm: number | null } | null;
  rows: { artworkNumber: string; designNumber: string | null; sobNumber: string; productName: string; ups: number }[];
  sides: { front: { c: boolean; m: boolean; y: boolean; k: boolean; pantoneInks: string[] }; back: { c: boolean; m: boolean; y: boolean; k: boolean; pantoneInks: string[] } } | null;
  details: StepDetails;
}

/**
 * Each time a step went out to its vendor (append-only): who to, which file, the requirements, and what was sent
 * (snapshot). Sent again (a correction, another vendor), the next round; the earlier round's links are withdrawn.
 */
export const processStepRounds = pgTable('process_step_rounds', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  stepId: uuid('step_id').notNull(),
  roundNo: integer('round_no').notNull(),
  supplierId: uuid('supplier_id'),
  supplierName: text('supplier_name'),
  fileUrl: text('file_url').notNull(),
  fileName: text('file_name'),
  requirements: text('requirements'),
  snapshot: jsonb('snapshot').$type<RoundSnapshot>().notNull(),
  sentBy: uuid('sent_by'),
  sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('process_step_rounds_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('process_step_rounds_no').on(t.stepId, t.roundNo),
  check('process_step_rounds_no_positive', sql`${t.roundNo} > 0`),
  foreignKey({ name: 'process_step_rounds_step_fk', columns: [t.tenantId, t.stepId], foreignColumns: [processSteps.tenantId, processSteps.id] }),
  foreignKey({ name: 'process_step_rounds_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
]);

/**
 * The tracking links of a round, one per recipient: the vendor's email (vendor) or one typed (manual). Only the
 * SHA-256 of the token is kept. No device lock (a vendor forwards the link inside the shop): the token, its expiry
 * and its withdrawal are the key. The first open is recorded once.
 */
export const processStepTokens = pgTable('process_step_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  stepId: uuid('step_id').notNull(),
  roundId: uuid('round_id').notNull(),
  kind: text('kind').notNull(),
  email: text('email').notNull(),
  tokenHash: text('token_hash').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  openedAt: timestamp('opened_at', { withTimezone: true }),
  // withdrawn (sent again) / cancelled (the step)
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokedReason: text('revoked_reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('process_step_tokens_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('process_step_tokens_hash').on(t.tenantId, t.tokenHash),
  index('process_step_tokens_round').on(t.tenantId, t.roundId),
  index('process_step_tokens_step').on(t.tenantId, t.stepId),
  check('process_step_tokens_kind', sql`${t.kind} in ('vendor', 'manual')`),
  foreignKey({ name: 'process_step_tokens_step_fk', columns: [t.tenantId, t.stepId], foreignColumns: [processSteps.tenantId, processSteps.id] }),
  foreignKey({ name: 'process_step_tokens_round_fk', columns: [t.tenantId, t.roundId], foreignColumns: [processStepRounds.tenantId, processStepRounds.id] }),
]);

/** The vendor's answers on the tracking page (append-only): ready or needs a change, a message, one attachment link */
export const processStepResponses = pgTable('process_step_responses', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  stepId: uuid('step_id').notNull(),
  roundId: uuid('round_id').notNull(),
  tokenId: uuid('token_id').notNull(),
  email: text('email').notNull(),
  // ready / needs_change
  answer: text('answer').notNull(),
  message: text('message').notNull(),
  attachmentUrl: text('attachment_url'),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('process_step_responses_tenant_id').on(t.tenantId, t.id),
  index('process_step_responses_round').on(t.tenantId, t.roundId),
  check('process_step_responses_answer', sql`${t.answer} in ('ready', 'needs_change')`),
  foreignKey({ name: 'process_step_responses_step_fk', columns: [t.tenantId, t.stepId], foreignColumns: [processSteps.tenantId, processSteps.id] }),
  foreignKey({ name: 'process_step_responses_round_fk', columns: [t.tenantId, t.roundId], foreignColumns: [processStepRounds.tenantId, processStepRounds.id] }),
  foreignKey({ name: 'process_step_responses_token_fk', columns: [t.tenantId, t.tokenId], foreignColumns: [processStepTokens.tenantId, processStepTokens.id] }),
]);

/**
 * The designer's decision on a die drawing after the vendor's response (append-only), once per round: approved,
 * correction required or rejected, with comments and a file link; it goes to the vendor and the CC (an event)
 */
export const processStepReviews = pgTable('process_step_reviews', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  stepId: uuid('step_id').notNull(),
  roundId: uuid('round_id').notNull(),
  decision: text('decision').notNull(),
  comments: text('comments'),
  fileUrl: text('file_url'),
  decidedBy: uuid('decided_by'),
  decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('process_step_reviews_tenant_id').on(t.tenantId, t.id),
  // A decision changed later on the same round is a new row (0329): the latest counts
  index('process_step_reviews_round').on(t.roundId),
  check('process_step_reviews_decision', sql`${t.decision} in ('approved', 'correction_required', 'rejected')`),
  foreignKey({ name: 'process_step_reviews_step_fk', columns: [t.tenantId, t.stepId], foreignColumns: [processSteps.tenantId, processSteps.id] }),
  foreignKey({ name: 'process_step_reviews_round_fk', columns: [t.tenantId, t.roundId], foreignColumns: [processStepRounds.tenantId, processStepRounds.id] }),
  foreignKey({ name: 'process_step_reviews_by_fk', columns: [t.tenantId, t.decidedBy], foreignColumns: [users.tenantId, users.id] }),
]);

/**
 * A received step's QC (owner 2026-12-26): the pieces checked, how many passed and how many were rejected. Rejected
 * pieces go back to the vendor for a remake (a new round). Who made the mistake decides whose stock the remake uses: the
 * vendor's (ours at the vendor stays) or ours (taken from our stock at the vendor). Cancelled when its Received is taken
 * back
 */
export const processStepQc = pgTable('process_step_qc', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  stepId: uuid('step_id').notNull(),
  roundNo: integer('round_no').notNull(),
  pieces: integer('pieces').notNull(),
  passed: integer('passed').notNull(),
  rejected: integer('rejected').notNull(),
  // vendor: the vendor remakes from its own; ours: the remake comes out of our stock at the vendor
  fault: text('fault'),
  note: text('note'),
  decidedBy: uuid('decided_by'),
  decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelReason: text('cancel_reason'),
}, (t) => [
  unique('process_step_qc_tenant_id').on(t.tenantId, t.id),
  index('process_step_qc_step').on(t.tenantId, t.stepId),
  check('process_step_qc_counts', sql`${t.pieces} > 0 and ${t.passed} >= 0 and ${t.rejected} >= 0 and ${t.passed} + ${t.rejected} = ${t.pieces}`),
  check('process_step_qc_fault', sql`(${t.rejected} = 0 and ${t.fault} is null) or (${t.rejected} > 0 and ${t.fault} in ('vendor', 'ours') and length(coalesce(${t.note}, '')) >= 5)`),
  check('process_step_qc_note', sql`${t.note} is null or length(${t.note}) <= 500`),
  foreignKey({ name: 'process_step_qc_step_fk', columns: [t.tenantId, t.stepId], foreignColumns: [processSteps.tenantId, processSteps.id] }),
  foreignKey({ name: 'process_step_qc_by_fk', columns: [t.tenantId, t.decidedBy], foreignColumns: [users.tenantId, users.id] }),
  index('process_step_qc_by_fk_idx').on(t.tenantId, t.decidedBy),
]);

/**
 * Our stock kept at a tooling vendor (owner 2026-12-26), per kind: blank printing plates, blank coating plates, die
 * boards, foil and emboss block blanks. Each move signed: added (we bought or sent them), counted (the count put right,
 * with why), used (a step's pieces, at its send; a remake of our mistake), returned (a step cancelled or its use
 * changed) and taken_back (the document that put it there was cancelled). The balance is the sum. A vendor with none added for a kind keeps no count of ours for it
 */
export const vendorToolStockMoves = pgTable('vendor_tool_stock_moves', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  supplierId: uuid('supplier_id').notNull(),
  kind: text('kind').notNull(),
  quantity: integer('quantity').notNull(),
  what: text('what').notNull(),
  stepId: uuid('step_id'),
  // The document that put it there or took it back (0351): a stock transfer to the vendor, the GRN of a PO delivered there
  docId: uuid('doc_id'),
  note: text('note'),
  // What the blanks were worth in our stock as they left it, and their posting in the stock ledger (0375)
  value: numeric('value', { precision: 18, scale: 4 }),
  postedDocId: uuid('posted_doc_id'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('vendor_tool_stock_moves_tenant_id').on(t.tenantId, t.id),
  index('vendor_tool_stock_moves_vendor').on(t.tenantId, t.supplierId, t.kind),
  index('vendor_tool_stock_moves_step').on(t.tenantId, t.stepId),
  check('vendor_tool_stock_moves_kind', sql`${t.kind} in ('printing_plate', 'coating_plate', 'die_drawing', 'foils', 'emboss')`),
  check('vendor_tool_stock_moves_what', sql`${t.what} in ('added', 'counted', 'used', 'returned', 'taken_back')`),
  check('vendor_tool_stock_moves_quantity', sql`${t.quantity} <> 0 and (${t.what} not in ('added', 'returned') or ${t.quantity} > 0) and (${t.what} not in ('used', 'taken_back') or ${t.quantity} < 0)`),
  check('vendor_tool_stock_moves_step', sql`(${t.what} in ('used', 'returned')) = (${t.stepId} is not null)`),
  check('vendor_tool_stock_moves_doc', sql`(${t.what} <> 'taken_back' or ${t.docId} is not null) and (${t.docId} is null or ${t.what} in ('added', 'taken_back'))`),
  foreignKey({ name: 'vendor_tool_stock_moves_doc_fk', columns: [t.tenantId, t.docId], foreignColumns: [documents.tenantId, documents.id] }),
  index('vendor_tool_stock_moves_doc_fk_idx').on(t.tenantId, t.docId),
  foreignKey({ name: 'vendor_tool_stock_moves_posted_fk', columns: [t.tenantId, t.postedDocId], foreignColumns: [documents.tenantId, documents.id] }),
  index('vendor_tool_stock_moves_posted_fk_idx').on(t.tenantId, t.postedDocId),
  check('vendor_tool_stock_moves_note', sql`${t.note} is null or length(${t.note}) <= 500`),
  foreignKey({ name: 'vendor_tool_stock_moves_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'vendor_tool_stock_moves_step_fk', columns: [t.tenantId, t.stepId], foreignColumns: [processSteps.tenantId, processSteps.id] }),
  foreignKey({ name: 'vendor_tool_stock_moves_by_fk', columns: [t.tenantId, t.createdBy], foreignColumns: [users.tenantId, users.id] }),
  index('vendor_tool_stock_moves_by_fk_idx').on(t.tenantId, t.createdBy),
]);
