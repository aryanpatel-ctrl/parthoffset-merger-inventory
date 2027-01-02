import { useState } from "react";
import { Link as RouterLink, useNavigate, useParams } from "react-router-dom";
import { Box, Button, Center, Flex, Link, Spinner, Text, useBreakpointValue } from "@chakra-ui/react";
import { qk, useFormDocQuery, useDocActions, getErrorMessage } from "../../../api/query";
import { grnService } from "../../../api/services/inventoryModule.service";
import AfterQcSection, { afterQcRowOf } from "../components/AfterQcSection";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import {
  DocPage, StatusIndicator, FieldSection, FieldGrid, ItemsGrid, ConnectionsPanel, ActivityFeed,
  formatDate, formatDateTime, formatNumber, formatQty, indicatorForStatus, formatMoney, formatRate,
} from "../../../shared/doc";
import { ReasonDialog, StepBar } from "../components";
import useStepView from "../hooks/useStepView";
import { grnPageStepsOf } from "../utils/stepView.js";
import { DOCSTATUS, docstatusOf, amendedFromOf, docUrlOf, viewUrlOf } from "../utils/docLifecycle";
import { stockItemDocs } from "../utils/stockMovement";
import { useAmend } from "../utils/useAmend";
import PalletRacks from "../pallets/PalletRacks";
import { Act } from "../pallets/parts";
import { printPallets } from "../pallets/labels";
import { acceptedSheets, isPaperLine, sheetRate } from "../pallets/sheets";
import useInventoryEnums from "../hooks/useInventoryEnums";
import { vendorStockLabel } from "../../../shared/vendorStock";
import DocTimeline from "../../../shared/doc/DocTimeline";

/** A PO delivered straight to a tooling vendor: who has the goods and which count of ours they are in */
const deliveredToWords = (grn) => (grn?.deliveredToVendors || []).map((v) => `${v.supplierName}: ${v.quantity ? `${formatNumber(v.quantity)} ` : ""}${vendorStockLabel(v.kind).toLowerCase()}`).join(", ");

const BASE = "/admin/inventory/grn";
// The inspection, Skip / Reset QC and posting to stock happen in Quality Check (its own sidebar entry)
const QC_BASE = "/admin/inventory/quality-check";
const money = formatMoney;
const nameOf = (u) => (u && typeof u === "object" ? u.name || u.userName || u.email : "") || "";
const idOf = (v) => (v && typeof v === "object" ? v._id : v) || null;
const near = (a, b) => Math.abs((Number(a) || 0) - (Number(b) || 0)) < 1e-6;
const transactionsOf = (grn) => grn?.inventoryTransactions || [];

/** What QC took and refused of a paper, in sheets (null: not checked yet) */
const SHEETS_OF = {
  acceptedQty: (l) => (l.acceptedStockQty === null || l.acceptedStockQty === undefined ? null : acceptedSheets(l)),
  rejectedQty: (l) => l.rejectedStockQty ?? null,
};
/** Sum of a line quantity over the GRN, per unit: "600 Kg, 20 Reams" */
const sumByUnit = (items, key) => {
  const units = {};
  (items || []).forEach((l) => {
    const sheets = isPaperLine(l) && SHEETS_OF[key](l) !== null;
    const unit = (sheets ? l.stockUom : l.unit) || "";
    units[unit] = (units[unit] || 0) + (Number(sheets ? SHEETS_OF[key](l) : l[key]) || 0);
  });
  const list = Object.entries(units).filter(([, q]) => q > 0);
  return { total: list.reduce((t, [, q]) => t + q, 0), text: list.map(([u, q]) => formatQty(q, u)).join(", ") };
};

/** The reason a cancelled GRN was cancelled with (the server appends "Cancelled: <reason>" to its remarks) */
const cancelReasonOf = (grn) => {
  const line = String(grn?.remarks || "").split("\n").reverse().find((l) => /^Cancelled: /.test(l));
  return line ? line.replace(/^Cancelled: /, "").trim() : "";
};
/** Remarks without the cancellation line (shown as its own notice) */
const remarksOf = (grn) => String(grn?.remarks || "").split("\n").filter((l) => !/^Cancelled: /.test(l)).join("\n").trim();

/**
 * Notice line of a GRN (UI standard §3.2): one sentence that says where the receipt stands and what is expected next.
 * Once sent, the inspection itself is Quality Check's: one line with its result and a link there (user decision 2026-10-25).
 */
const grnNotice = (grn, { canUpdate }) => {
  if (!grn) return null;
  const s = grn.grnStatus;
  if (s === "cancelled") {
    const reason = cancelReasonOf(grn);
    return { color: "red", text: `Cancelled${grn.updatedAt ? ` on ${formatDate(grn.updatedAt)}` : ""}${reason ? `: ${reason}` : ""}. Nothing from this receipt is in stock.` };
  }
  if (s === "draft") {
    return { color: "blue", text: canUpdate ? "Draft. Check the received quantities, then send it to Quality Check." : "Draft, waiting to be sent to Quality Check." };
  }
  const openQc = { label: "Open QC", to: `${QC_BASE}/${grn._id}` };
  const line = (color, text) => ({ color, text: `${text} · ${openQc.label}`, segments: [`${text} · `, openQc] });
  if (s === "pending_qc") return line("orange", "In Quality Check");
  // QC done: "<A> accepted, <R> rejected" (rejected left out when nothing was), then whether it is in stock
  const accepted = sumByUnit(grn.items, "acceptedQty");
  const rejected = sumByUnit(grn.items, "rejectedQty");
  const result = `QC done: ${accepted.text || "nothing"} accepted${rejected.total > 0 ? `, ${rejected.text} rejected` : ""}`;
  if (s === "posted" || (["qc_passed", "qc_failed"].includes(s) && grn.postedToInventory)) {
    // What happened to the rejected goods after QC (the QC result stays as recorded)
    const after = grn.afterQc?.summary ? ` · after QC: ${grn.afterQc.summary.replace(/\.$/, "")}` : "";
    return line(grn.afterQc?.open ? "orange" : "green", `${result} · posted to stock${grn.postedAt ? ` on ${formatDate(grn.postedAt)}` : ""}${after}`);
  }
  if (s === "qc_passed" || s === "qc_failed") return line(s === "qc_failed" ? "red" : "orange", `${result} · not posted to stock yet`);
  return null;
};

/**
 * Goods Receipt Note document page (UI standard §3): /admin/inventory/grn/:id. The store keeper's page: a draft is
 * edited ("Edit") and sent to Quality Check; from then on "Open Quality Check" leads to the inspection, Skip / Reset
 * QC and posting to stock (QualityCheckDoc). Cancel and Amend stay here.
 */
export default function GoodsReceiptNoteDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { showSuccess, showError } = useCustomToast();
  // Option labels (rejection / variance reasons, QC statuses, item types) come from the server, never typed here
  const { labelOf } = useInventoryEnums();

  const can = {
    create: hasPermission("grn_create"),
    update: hasPermission("grn_update"),
    post: hasPermission("grn_post"),
  };

  // ---------------------------------------------------------------- data
  const docQuery = useFormDocQuery({ entity: qk.inventory.grn, id, fetchFn: grnService.getById, onError: () => {} });
  const grn = docQuery.data || null;
  const status = grn?.grnStatus || "draft";
  const docstatus = docstatusOf(grn, "grn");

  // Create GRN → Sent to QC (user decision 2026-10-25): the inspection and posting are Quality Check's steps
  const pageSteps = grnPageStepsOf(grn);
  const stepView = useStepView({
    currentStep: pageSteps.currentStep,
    maxStep: pageSteps.maxStep,
    reachedStep: pageSteps.reachedStep,
    isCancelled: status === "cancelled",
    isCreate: false,
    loaded: !!grn,
    isDirty: false,
  });
  // Each step shows its own body (as MaterialRequisitionDoc): 1 the receipt as recorded, 2 what was handed to QC.
  // A draft opens on step 1; sent, inspected, posted or cancelled after sending: on step 2
  const bodyStep = stepView.viewStep || (pageSteps.currentStep === 1 ? 1 : 2);

  // ---------------------------------------------------------------- actions
  const act = useDocActions(qk.inventory.grn, id, "grn");
  const { amend, amending } = useAmend({ docType: "grn", amendFn: grnService.amend, invalidate: "grn" });
  const [busyKey, setBusyKey] = useState(null);
  const [cancelOpen, setCancelOpen] = useState(false);

  const run = async (key, fn, { success, done } = {}) => {
    setBusyKey(key);
    try {
      const response = await fn();
      if (success) showSuccess(...(typeof success === "function" ? success(response) : success));
      done?.(response);
      return response;
    } finally {
      setBusyKey(null);
    }
  };
  const toastError = (title) => (error) => showError(title, getErrorMessage(error, "Something went wrong"));

  const submitQC = () => run("submitQC", () => act(grnService.submitQC, id), { success: ["Sent to Quality Check", `${grn?.grnNumber} is waiting for the inspection`] }).catch(toastError("Could not send to Quality Check"));
  // Throws on failure so the dialog shows the server's reason (e.g. goods already issued, return already sent)
  const cancel = (reason) => run("cancel", () => act(grnService.cancel, id, { reason }), { success: (r) => ["Cancelled", r?.message || `${grn?.grnNumber} was cancelled`], done: () => setCancelOpen(false) });

  // ---------------------------------------------------------------- head
  // Changing what was received is the receiver's job: grn_update AND grn_create (as the server: grn.routes / service)
  const editable = !!grn && docstatus === DOCSTATUS.DRAFT && status === "draft" && can.update && can.create;
  // Sent to QC and not posted yet: the next steps are in Quality Check
  const inQualityCheck = ["pending_qc", "qc_passed", "qc_failed"].includes(status) && !grn?.postedToInventory;
  // Cancel after the draft stage (a draft is deleted from the list instead); a posted GRN also needs grn_post
  const canCancel = !!grn && docstatus !== DOCSTATUS.CANCELLED
    && (status === "posted" ? can.update && can.post : ["pending_qc", "qc_passed", "qc_failed"].includes(status) && can.update);

  let primaryAction = null;
  let secondaryAction = null;
  const actionsMenu = [];
  if (grn) {
    if (status === "draft" && can.update) primaryAction = { label: "Send to QC", onClick: submitQC, isLoading: busyKey === "submitQC", shortcut: "mod+s" };
    if (inQualityCheck) primaryAction = { label: "Open Quality Check", onClick: () => navigate(`${QC_BASE}/${id}`), shortcut: "mod+s" };
    if (status === "cancelled" && can.create) primaryAction = { label: "Amend", onClick: () => amend(id), isLoading: amending, shortcut: "mod+s" };
    if (editable) secondaryAction = { label: "Edit", onClick: () => navigate(`${BASE}/edit/${id}`) };

    if (canCancel) actionsMenu.push({ label: "Cancel…", onClick: () => setCancelOpen(true), danger: true });
  }

  const notice = grnNotice(grn, { canUpdate: can.update });

  // ---------------------------------------------------------------- fields
  const amendedFrom = amendedFromOf(grn, "grn");
  const po = grn?.purchaseOrder && typeof grn.purchaseOrder === "object" ? grn.purchaseOrder : null;
  const poId = idOf(grn?.purchaseOrder);
  // The supplier as at receipt (the GRN's copy); older GRNs: the supplier master
  const supplierName = grn?.supplierSnapshot?.name || grn?.supplier?.supplierName || po?.supplier?.supplierName || "";
  const gateEntryId = idOf(grn?.gateEntry);
  const warehouse = grn?.receivingWarehouse && typeof grn.receivingWarehouse === "object" ? grn.receivingWarehouse : null;
  const link = (to, label) => <Link as={RouterLink} to={to} textDecoration="underline">{label}</Link>;
  // The gate entry list opens an entry in its popup (no document page of its own yet)
  // Gate entries have no document page yet: the record opens on its form
  const gateEntryUrl = (gid) => `/admin/inventory/gate-entry/edit/${gid}`;
  // Only what a receipt's reader needs (owner 2026-11-16, as the PO page): who it came from, on which PO, when and
  // where it went; the challan, the supplier's invoice and the vehicle only when they were noted. The gate entry and
  // the PO are also in the right panel's connections; who received it is in its history
  // (three author's columns: ERPNext's two-column form pours them evenly, after the empty ones are left out)
  const headerColumns = grn ? [
    [
      { name: "supplier", label: "Supplier", value: supplierName },
      { name: "purchaseOrder", label: "Purchase Order", display: poId ? link(viewUrlOf("po", poId), po?.poNumber || "Open") : null },
      { name: "receiptDate", label: "Receipt date", value: formatDate(grn.receiptDate) },
    ],
    [
      { name: "receivingWarehouse", label: "Receiving warehouse", value: warehouse ? warehouse.fullName || warehouse.locationCode : "" },
      // A PO delivered straight to a tooling vendor: the accepted goods go into the vendor's count, not our stock
      { name: "deliveredToVendors", label: "Delivered to", editable: false, hideEmpty: true, value: deliveredToWords(grn) },
      { name: "amendedFrom", label: "Amended from", hideEmpty: true, display: amendedFrom ? link(docUrlOf("grn", amendedFrom.id), amendedFrom.number) : null },
    ],
    [
      { name: "challanNumber", label: "Challan no.", hideEmpty: true, value: grn.challanNumber },
      { name: "supplierInvoiceNo", label: "Supplier invoice no.", hideEmpty: true, value: grn.supplierInvoiceNo },
      { name: "vehicleNumber", label: "Vehicle", hideEmpty: true, value: grn.vehicleNumber },
    ],
  ] : [];

  const items = grn?.items || [];
  const anyBatch = items.some((l) => l.batchNumber || l.expiryDate);
  const anyLocation = items.some((l) => l.storageLocation || l.locationName);
  const anyRejected = items.some((l) => (l.rejectedQty || 0) > 0);
  // Paper is said in sheets (owner 2027-01-01), a line a pallet; its Kg only small beside the order
  const palletWords = (l) => (isPaperLine(l) && l.pallet ? <Text fontSize="xs" color="fg.subtle">Pallet {l.pallet}</Text> : null);
  const qtyOf = (l) => (isPaperLine(l) ? formatQty(l.countedSheets, l.stockUom) : formatQty(l.receivedQty, l.unit));
  // Challan quantity and the variance reason, under the received quantity when they differ
  const challanNote = (l) => (isPaperLine(l) ? (l.challanSheets ? <Text fontSize="xs" color="fg.subtle">Challan {formatQty(l.challanSheets, l.stockUom)}{l.pallets > 1 ? ` on ${l.pallets} pallets` : ""}</Text> : null) : l.challanQty !== null && l.challanQty !== undefined && !near(l.challanQty, l.receivedQty) ? (
    <Text fontSize="xs" color="fg.subtle">
      Challan {formatQty(l.challanQty, l.unit)}{l.varianceReason?.code ? ` · ${labelOf("varianceReasons", l.varianceReason.code)}` : ""}{l.varianceReason?.text ? ` (${l.varianceReason.text})` : ""}
    </Text>
  ) : null);
  // Paper bought by the Kg with its sheets counted (catch weight): what the weight gives, the count, the difference
  const countNote = (l) => (!isPaperLine(l) && l.countedStockQty !== null && l.countedStockQty !== undefined ? (
    <Text fontSize="xs" color="fg.subtle">
      Expected {formatQty(l.expectedStockQty, l.stockUom)} · counted {formatQty(l.countedStockQty, l.stockUom)}
      {l.countDifference ? ` (${l.countDifference > 0 ? "+" : ""}${formatQty(l.countDifference, "")})` : ""}
    </Text>
  ) : null);
  // The bin's name when the goods were put in (stored on the line); older GRNs: the bin as it is now
  // A line delivered straight to a tooling vendor: the vendor, not our store
  const binOf = (l) => l.deliveredTo || l.locationName || (l.storageLocation && typeof l.storageLocation === "object" ? l.storageLocation.fullName || l.storageLocation.locationCode : null) || "—";
  const batchColumn = { key: "batch", label: "Batch / expiry", hidden: !anyBatch, render: (l) => (l.batchNumber || l.expiryDate
    ? <Box><Text fontSize="sm">{l.batchNumber || "—"}</Text>{l.expiryDate && <Text fontSize="xs" color="fg.subtle">Expires {formatDate(l.expiryDate)}</Text>}</Box>
    : "—") };
  // What was received only: the accepted / rejected quantities and each line's QC result are on the Quality Check page
  const itemColumns = [
    { key: "item", label: "Item", render: (l) => (
      <Box>
        <Text fontSize="sm" color="fg.default">{l.itemName}</Text>
        {palletWords(l)}
        {(l.specification || l.hsnCode || l.itemType) && (
          <Text fontSize="xs" color="fg.subtle">{[labelOf("itemTypes", l.itemType), l.specification, l.hsnCode ? `HSN ${l.hsnCode}` : ""].filter(Boolean).join(" · ")}</Text>
        )}
      </Box>
    ) },
    { key: "orderedQty", label: "Ordered (at receipt)", align: "right", render: (l) => (isPaperLine(l) && l.orderedStockQty ? (
      formatQty(l.orderedStockQty, l.stockUom)
    ) : formatQty(l.orderedQty, l.unit)) },
    { key: "receivedQty", label: "Received", align: "right", render: (l) => (
      <Box>
        <Text fontSize="sm">{qtyOf(l)}</Text>
        {challanNote(l)}
        {countNote(l)}
      </Box>
    ) },
    batchColumn,
    { key: "location", label: "Location", hidden: !anyLocation, render: binOf },
    { key: "rate", label: "Rate", align: "right", render: (l) => formatRate(sheetRate(l)) },
    { key: "amount", label: "Amount", align: "right", render: (l) => money(l.amount) },
  ];

  // Step 2: what was handed to QC, quantities only; the accepted / rejected split is on the Quality Check page
  const sentColumns = [
    itemColumns[0],
    { key: "sentQty", label: "Sent for inspection", align: "right", render: (l) => (
      <Box>
        <Text fontSize="sm">{qtyOf(l)}</Text>
        {challanNote(l)}
        {countNote(l)}
      </Box>
    ) },
    batchColumn,
    // In QC the goods wait in the receiving bin; once QC is done that is where the accepted goods went
    { key: "waitingIn", label: inQualityCheck ? "Waiting in" : "Received into", hidden: !anyLocation, render: binOf },
  ];

  const totals = grn ? [
    { label: "Subtotal", value: grn.subtotal },
    (grn.totalGstAmount || 0) > 0 && { label: "GST", value: grn.totalGstAmount },
    { label: "Total", value: grn.totalAmount, strong: true },
  ].filter(Boolean) : [];

  const remarks = remarksOf(grn);
  // Step 1: the receipt as recorded (a draft is changed with Edit; after sending it stays as it was created)
  const labels = items.filter((l) => l.pallet).map((l) => ({ batch: l.pallet, item: { name: l.itemName, uom: l.stockUom }, quantity: l.countedSheets, from: `${grn.grnNumber}, ${supplierName}` }));
  const labelsButton = labels.length > 0 && status !== "draft" && status !== "cancelled" && status !== "posted" && (
    <Flex justify="flex-end" mt={2}><Act plain testId="grn-labels" onClick={() => printPallets(grn.grnNumber, labels).catch(toastError("Not printed"))}>Print pallet labels</Act></Flex>
  );
  const receiptBody = grn && (
    <>
      <FieldSection>
        <FieldGrid mode="read" columns={headerColumns} />
      </FieldSection>
      <FieldSection label={`Items (${items.length})`} id="grn-items">
        <ItemsGrid mode="read" columns={itemColumns} rows={items} emptyText="No lines" />
        <Flex justify="flex-end" mt={3}>
          <Box minW="240px" fontSize="sm" sx={{ fontVariantNumeric: "tabular-nums" }} data-testid="grn-totals">
            {totals.map((t) => (
              <Flex key={t.label} justify="space-between" py={1} borderTop={t.strong ? "1px solid" : undefined} borderColor="border.default" fontWeight={t.strong ? "medium" : undefined}>
                <Text color={t.strong ? "fg.default" : "fg.muted"}>{t.label}</Text>
                <Text color="fg.default">{money(t.value)}</Text>
              </Flex>
            ))}
          </Box>
        </Flex>
      </FieldSection>
      <FieldSection label="Remarks" hidden={!remarks}>
        <FieldGrid mode="read" columns={[[{ name: "remarks", label: "Remarks", value: remarks, type: "textarea" }]]} />
      </FieldSection>
    </>
  );

  // Step 2: what was handed to Quality Check. Who / when are recorded when it is sent; older GRNs have neither
  const sentBy = nameOf(grn?.qcSubmittedBy);
  const sentAt = grn?.qcSubmittedAt ? formatDateTime(grn.qcSubmittedAt) : "";
  const sentLine = `Sent to Quality Check${sentBy ? ` by ${sentBy}` : ""}${sentAt ? ` on ${sentAt}` : ""}`;
  const movementDocs = transactionsOf(grn).length ? stockItemDocs(items) : [];
  // Everything rejected at QC and kept / passed a retest later: no receipt value, but goods came in from quarantine
  const stockValue = grn?.stockValue || (grn?.afterQc?.releasedValue ? { lines: [], total: 0 } : null);
  const inStock = !!stockValue && status !== "cancelled";
  const sentBody = grn && (
    <>
      <FieldSection id="grn-sent">
        <Flex justify="space-between" align="flex-start" gap={3} wrap="wrap">
          <Box>
            <Text fontSize="sm" color="fg.default">{sentLine}</Text>
          </Box>
          <Button as={RouterLink} to={`${QC_BASE}/${id}`} size="sm" variant="secondary">Open Quality Check</Button>
        </Flex>
      </FieldSection>
      <FieldSection label={`Items sent for inspection (${items.length})`} id="grn-qc-items">
        <ItemsGrid mode="read" columns={sentColumns} rows={items} emptyText="No lines" renderBelow={(l, i) => afterQcRowOf(grn, i)} />
        {labelsButton}
      </FieldSection>
      {status === "posted" && <PalletRacks grn={id} from={`${grn.grnNumber}, ${supplierName}`} />}
      <AfterQcSection grn={grn} id="grn-after-qc" />
      {/* Posted: what the accepted goods are worth in stock (the PO rate plus their share of the PO's freight /
          charges, from the stock ledger) and each item's movements */}
      {inStock && (
        <FieldSection label="Into stock" id="grn-into-stock">
          {deliveredToWords(grn) && <Text fontSize="sm" color="fg.default" mb={2} data-testid="grn-delivered-to">Delivered to {deliveredToWords(grn)}</Text>}
          <Box maxW="420px" fontSize="sm" sx={{ fontVariantNumeric: "tabular-nums" }} data-testid="grn-stock-value">
            <Flex justify="space-between" py={1} fontWeight="medium">
              <Text color="fg.default">Stock value</Text>
              <Text color="fg.default">{money(stockValue.total)}</Text>
            </Flex>
            {stockValue.lines.map((l) => (
              <Text key={`${l.itemName}|${l.unit}`} fontSize="xs" color="fg.subtle">
                {l.itemName}: {formatNumber(l.quantity)} {l.unit} at {formatRate(l.rate)} each (rate + freight / charges share)
              </Text>
            ))}
            {/* Rejected goods that entered stock after QC (kept / passed a retest): shown under the value as posted */}
            {grn.afterQc?.releasedValue && (
              <Box mt={2} data-testid="grn-released-value">
                {grn.afterQc.releasedValue.lines.map((l) => (
                  <Text key={`${l.itemName}|${l.unit}`} fontSize="xs" color="fg.default">
                    After QC: + {formatNumber(l.quantity)} {l.unit} {l.itemName} released from quarantine ({money(l.value)})
                  </Text>
                ))}
                <Flex justify="space-between" py={1} fontWeight="medium" borderTop="1px solid" borderColor="border.default" mt={1}>
                  <Text color="fg.default">From this receipt in the end</Text>
                  <Text color="fg.default">{money(stockValue.total + grn.afterQc.releasedValue.total)}</Text>
                </Flex>
              </Box>
            )}
            {movementDocs.length > 0 && (
              <Text fontSize="xs" color="fg.muted" mt={2}>
                Stock movements:{" "}
                {movementDocs.map((d, i) => <span key={d.to}>{i > 0 && ", "}{link(d.to, d.label)}</span>)}
              </Text>
            )}
          </Box>
        </FieldSection>
      )}
    </>
  );
  const details = bodyStep === 1 ? receiptBody : sentBody;

  // ---------------------------------------------------------------- connections (side panel)
  const pr = grn?.purchaseReturn && typeof grn.purchaseReturn === "object" ? grn.purchaseReturn : null;
  const prId = idOf(grn?.purchaseReturn);
  const transactions = transactionsOf(grn);
  const connections = grn && (
    <ConnectionsPanel variant="side" groups={[
      { label: "Source", items: [
        { label: "Purchase Order", count: poId ? 1 : 0, docs: poId ? [{ label: po?.poNumber || "Open", to: viewUrlOf("po", poId) }] : [] },
        { label: "Gate Entry", count: gateEntryId ? 1 : 0, docs: gateEntryId ? [{ label: grn.gateEntry?.gateEntryNumber || "Open", to: gateEntryUrl(gateEntryId) }] : [] },
      ] },
      { label: "Follow-up", items: [
        { label: "Purchase Return", count: prId ? 1 : 0, docs: prId ? [{ label: pr?.returnNumber || "Open", to: viewUrlOf("purchaseReturn", prId), status: indicatorForStatus("purchaseReturn", pr?.returnStatus)?.label }] : [] },
        // Posted: each item's page in Stock Balance (its movements, this receipt's included)
        { label: "Stock movements", count: transactions.length ? stockItemDocs(grn.items).length : 0, docs: transactions.length ? stockItemDocs(grn.items) : [] },
      ] },
    ]} />
  );

  const tabs = grn ? [
    { key: "details", label: "Details", content: details },
  ] : [];

  // ---------------------------------------------------------------- side panel
  const cancelReason = cancelReasonOf(grn);
  const meta = grn ? [
    { key: "created", text: `Created by ${nameOf(grn.createdBy) || "someone"}`, at: grn.createdAt },
    grn.qualityCheckDate && { key: "qc", text: `QC done by ${nameOf(grn.qualityCheckedBy) || "the inspector"}`, at: grn.qualityCheckDate, comment: grn.qualityCheckNotes },
    grn.postedAt && { key: "posted", text: `Posted to stock by ${nameOf(grn.postedBy) || "someone"}`, at: grn.postedAt },
    status === "cancelled" && { key: "cancelled", text: "Cancelled", at: grn.updatedAt, comment: cancelReason },
    grn.updatedAt && Math.abs(new Date(grn.updatedAt) - new Date(grn.createdAt)) > 10000 && { key: "edited", text: "Last changed", at: grn.updatedAt },
  ].filter(Boolean) : [];
  const sidePanelShown = useBreakpointValue({ base: false, lg: true }, { ssr: false });

  // ---------------------------------------------------------------- render
  if (!grn) {
    const notFound = docQuery.query?.isError;
    return (
      <Center minH="240px" flexDirection="column" gap={3}>
        {notFound ? (
          <>
            <Text fontSize="sm" color="fg.muted">{getErrorMessage(docQuery.query.error, "Goods Receipt Note not found.")}</Text>
            <Button size="sm" variant="secondary" onClick={() => navigate(BASE)}>Back to Goods Receipt Notes</Button>
          </>
        ) : <Spinner size="md" color="fg.subtle" />}
      </Center>
    );
  }

  return (
    <>
      <DocPage
        // ERPNext's desk look, as the PO page (owner 2026-11-16), with its right panel kept: the GRN's history and its
        // connected documents (PO, gate entry, purchase return, stock movements); the numbered steps on top
        look="erp"
        breadcrumbs={[{ label: "Inventory" }, { label: "Goods Receipt (GRN)", to: BASE }]}
        steps={(
          <Box px={{ base: 2, md: "36px" }} pt="15px">
            <StepBar stepView={stepView} docType="grn" currentStatus={status} steps={pageSteps.steps} doc={grn} />
          </Box>
        )}
        title={grn.grnNumber}
        subtitle={supplierName || undefined}
        indicator={<StatusIndicator docType="grn" doc={grn} size="md" />}
        primaryAction={primaryAction}
        secondaryAction={secondaryAction}
        actionsMenu={actionsMenu}
        busy={!!busyKey || amending}
        notice={notice}
        stepBar={<StepBar stepView={stepView} docType="grn" currentStatus={status} steps={pageSteps.steps} doc={grn} />}
        tabs={tabs}
        meta={meta}
        sideBelow={connections}
        activity={(
          <>
            <DocTimeline docId={id} testId="grn-comments" commentsOnly />
            <ActivityFeed docType="grn" docId={id} queryKey={[...qk.inventory.grn.detail(id), "activity"]} hideTypes={sidePanelShown ? HIDDEN_WITH_SIDE_PANEL : undefined} />
          </>
        )}
      />

      <ReasonDialog
        isOpen={cancelOpen}
        title={`Cancel ${grn.grnNumber}?`}
        prompt={status === "posted"
          ? `The stock this GRN added is taken back out${anyRejected ? ", its quarantined goods too," : ""} and the PO's received quantities go back, so the goods can be received again${prId ? "; its purchase return is cancelled if it was not sent yet" : ""}. This cannot be undone.`
          : "Nothing was added to stock yet. The GRN is closed and its quantities can be received on a new GRN. This cannot be undone."}
        placeholder="Reason for cancelling (at least 5 characters)"
        confirmLabel="Cancel GRN"
        closeLabel="Keep GRN"
        colorScheme="red"
        minLength={5}
        isLoading={busyKey === "cancel"}
        onConfirm={cancel}
        onClose={() => busyKey !== "cancel" && setCancelOpen(false)}
      />
    </>
  );
}

const HIDDEN_WITH_SIDE_PANEL = ["created", "edited"];
