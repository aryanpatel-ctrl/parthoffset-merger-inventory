import { Fragment, useMemo, useRef, useState } from "react";
import { Link as RouterLink, useNavigate, useParams } from "react-router-dom";
import {
  AlertDialog, AlertDialogBody, AlertDialogContent, AlertDialogFooter, AlertDialogHeader, AlertDialogOverlay,
  Box, Button, Center, Flex, FormControl, FormErrorMessage, FormLabel, Input, Link, Spinner, Text, Textarea, useBreakpointValue,
} from "@chakra-ui/react";
import { qk, useFormDocQuery, useDocActions, getErrorMessage } from "../../../api/query";
import { debitNoteService } from "../../../api/services/inventoryModule.service";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import {
  DocPage, StatusIndicator, FieldSection, FieldGrid, ItemsGrid, ConnectionsPanel, ActivityFeed,
  formatDate, formatQty, formatMoney, formatRate,
} from "../../../shared/doc";
import { ReasonDialog, StepBar } from "../components";
import DocTimeline from "../../../shared/doc/DocTimeline";
import useStepView from "../hooks/useStepView";
import { getStepForStatus, reachedStepOf, displayStepsFor } from "../utils/stepView.js";
import { viewUrlOf } from "../utils/docLifecycle";
import useInventoryEnums from "../hooks/useInventoryEnums";

const BASE = "/admin/inventory/debit-note";
const money = formatMoney;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const nameOf = (u) => (u && typeof u === "object" ? u.name || u.userName || u.email : "") || "";
const idOf = (v) => (v && typeof v === "object" ? v._id : v) || null;
const objOf = (v) => (v && typeof v === "object" ? v : null);

// The backend has no amend for debit notes (manual creation is disabled), so there is no Amend here.
const resolveDisputeOf = (id, data) => debitNoteService.resolveDispute(id, data);

/** The supplier's reason, as markDisputed appends it to the remarks ("Disputed: <reason>"), last one wins */
const disputeReasonOf = (dn) => {
  const lines = String(dn?.remarks || "").split("\n").map((l) => l.trim()).filter((l) => l.startsWith("Disputed:"));
  return lines.length ? lines[lines.length - 1].replace(/^Disputed:\s*/, "") : "";
};

/** "MR-2026-0002 → PO-2026-0003 · Aryan Test Supplier · 80 of 80 Sheets received" (links), or nothing */
const replacementLine = (rep, link) => {
  if (!rep?.requisition) return null;
  const fmt = (v) => Number(v || 0).toLocaleString("en-IN", { maximumFractionDigits: 3 });
  const parts = [link(viewUrlOf("mr", rep.requisition._id), rep.requisition.requisitionNo)];
  rep.purchaseOrders.forEach((p) => {
    parts.push(" → ", link(viewUrlOf("po", p._id), p.poNumber), ` · ${p.supplierName || ""} · ${fmt(p.received)} of ${fmt(p.ordered)} ${p.unit} received`);
  });
  if (!rep.purchaseOrders.length) parts.push(rep.rfqs.length ? ` → ${rep.rfqs.map((r) => r.rfqNumber).join(", ")} (no PO yet)` : " (no RFQ yet)");
  return <Text as="span">{parts.map((x, i) => <Fragment key={i}>{x}</Fragment>)}</Text>;
};

/**
 * The supplier as on the debit note: its copy from the day it was raised (name, GSTIN, email); older notes: the
 * supplier master (or the old Vendor record)
 */
const partyOf = (dn) => {
  const s = dn?.supplierSnapshot;
  if (s && (s.name || s.at)) return { name: s.name || "", gstNo: s.gstNo || "", email: s.email || "" };
  return { name: dn?.supplier?.supplierName || dn?.vendor?.vendorName || "", gstNo: dn?.supplier?.gstNo || dn?.vendor?.gstNo || "", email: dn?.supplier?.email || dn?.vendor?.email || "" };
};

/**
 * Notice line of a debit note (UI standard §3.2): where the recovery stands and what is expected next.
 */
const dnNotice = (dn, { canSend, canSettle }) => {
  if (!dn) return null;
  const s = dn.debitNoteStatus;
  const supplier = partyOf(dn).name || "the supplier";
  const pr = objOf(dn.purchaseReturn);
  const pending = round2((dn.totalAmount || 0) - (dn.settledAmount || 0));
  const by = (u) => (nameOf(u) ? ` by ${nameOf(u)}` : "");
  if (s === "cancelled") {
    // Cancelled after a dispute: the return went back to the supplier for a new decision (purchaseReturnFlow.onDebitNoteCancelled)
    const reopened = pr?.returnStatus === "sent_to_vendor" ? ` ${pr.returnNumber || "Its purchase return"} is open again for the supplier's decision.` : "";
    return { color: "red", text: `Cancelled${by(dn.cancelledBy)}${dn.cancelledAt ? ` on ${formatDate(dn.cancelledAt)}` : ""}${dn.cancellationReason ? `: ${dn.cancellationReason}` : ""}.${reopened}` };
  }
  if (s === "disputed") {
    const reason = disputeReasonOf(dn);
    return { color: "red", text: `${supplier} disputes this debit note${reason ? `: "${reason}"` : ""}. Once agreed, mark it accepted; or cancel it, and its purchase return opens again for a new decision.` };
  }
  if (s === "draft") return { color: "blue", text: canSend ? `Draft. Check the lines, then send it to ${supplier}.` : "Draft, not sent to the supplier yet." };
  if (s === "sent") return { color: "orange", text: `Sent to ${supplier}${dn.sentToVendorAt ? ` on ${formatDate(dn.sentToVendorAt)}` : ""}, waiting for the supplier to accept it.` };
  if (s === "accepted") {
    // How the money comes back (deducted from the supplier's bill, or refunded): recorded here with "Record settlement…"
    const poNo = objOf(dn.purchaseOrder)?.poNumber;
    const how = canSettle
      ? ` When ${supplier} deducts it from the bill${poNo ? ` for ${poNo}` : ""} or refunds it, record it with "Record settlement…".`
      : "";
    return { color: "blue", text: `Accepted by ${supplier}${dn.vendorAcknowledgedAt ? ` on ${formatDate(dn.vendorAcknowledgedAt)}` : ""}. ${money(pending)} to recover, nothing recovered yet.${how}` };
  }
  if (s === "partially_settled") return { color: "orange", text: `${money(dn.settledAmount)} settled, ${money(pending)} pending.${canSettle ? " Record the rest when it comes." : ""}` };
  if (s === "settled") {
    return { color: "green", text: `Settled in full${dn.settledAgainst ? ` against ${dn.settledAgainst}` : ""}${dn.settledDate ? ` on ${formatDate(dn.settledDate)}` : ""}.${pr ? ` ${pr.returnNumber || "Its purchase return"} is complete.` : ""}` };
  }
  return null;
};

/**
 * Remarks of a debit note: the one field that can change (an "allow on submit" field; amounts come from the
 * purchase return). Mounted only while open, so it starts from the current remarks; a failure is shown in it.
 */
function RemarksDialog({ initial, onSave, onClose, isLoading }) {
  const cancelRef = useRef();
  const [text, setText] = useState(initial || "");
  const [error, setError] = useState("");
  const save = async () => {
    try {
      await onSave(text.trim());
    } catch (err) {
      setError(getErrorMessage(err, "Could not save the remarks"));
    }
  };
  const close = () => !isLoading && onClose();
  return (
    <AlertDialog isOpen leastDestructiveRef={cancelRef} onClose={close} isCentered size="md">
      <AlertDialogOverlay>
        <AlertDialogContent>
          <AlertDialogHeader fontSize="sm" fontWeight="600" py={2} px={3}>Edit remarks</AlertDialogHeader>
          <AlertDialogBody py={2} px={3}>
            <FormControl isInvalid={!!error}>
              <Textarea size="sm" rows={5} autoFocus value={text} placeholder="Remarks" onChange={(e) => { setText(e.target.value); if (error) setError(""); }} />
              <FormErrorMessage fontSize="12px" lineHeight="short">{error}</FormErrorMessage>
            </FormControl>
          </AlertDialogBody>
          <AlertDialogFooter py={2} px={3}>
            <Button ref={cancelRef} onClick={close} size="xs" variant="outline" isDisabled={isLoading}>Back</Button>
            <Button colorScheme="blue" onClick={save} ml={2} size="xs" isLoading={isLoading}>Save remarks</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialogOverlay>
    </AlertDialog>
  );
}

/**
 * Debit Note document page (UI standard §3): /admin/inventory/debit-note/:id. One URL per debit note (there is
 * no separate edit form): the remarks are changed with "Edit remarks…"; the supplier's answer, settlements and
 * cancelling live in the sticky head and keep the user on the document. Debit notes come from a purchase return
 * (the supplier chose a debit instead of replacing rejected goods) and are already accepted when raised; the
 * draft / sent steps (Send to supplier, Supplier accepted) only exist for older notes, so they sit in the menu.
 */
export default function DebitNoteDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { showSuccess, showError } = useCustomToast();
  // Status and type labels come from the server, never typed here
  const { labelOf } = useInventoryEnums();

  const can = {
    update: hasPermission("debitNote_update"),
    settle: hasPermission("debitNote_settle"),
  };

  // ---------------------------------------------------------------- data
  const docQuery = useFormDocQuery({ entity: qk.inventory.debitNote, id, fetchFn: debitNoteService.getById, onError: () => {} });
  const dn = docQuery.data || null;
  const status = dn?.debitNoteStatus || "draft";
  const pending = dn ? round2((dn.totalAmount || 0) - (dn.settledAmount || 0)) : 0;

  const stepView = useStepView({
    currentStep: getStepForStatus(status, "debitNote"),
    maxStep: 4,
    reachedStep: reachedStepOf("debitNote", dn),
    isCancelled: status === "cancelled",
    isCreate: false,
    loaded: !!dn,
    isDirty: false,
  });

  // ---------------------------------------------------------------- actions
  const act = useDocActions(qk.inventory.debitNote, id, "debitNote");
  const [busyKey, setBusyKey] = useState(null);
  const [dialog, setDialog] = useState(null); // "cancel" | "dispute" | "agreed" | "settle" | "remarks"
  const [settlement, setSettlement] = useState({ amount: "", settledAgainst: "" });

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

  const send = () => run("send", () => act(debitNoteService.send, id), { success: ["Sent", `${dn?.debitNoteNumber} is with the supplier`] }).catch(toastError("Could not send"));
  const accept = () => run("accept", () => act(debitNoteService.accept, id), { success: ["Accepted", `${dn?.debitNoteNumber} marked as accepted by the supplier`] }).catch(toastError("Could not record acceptance"));
  // Dialog actions throw into the dialog (ReasonDialog shows the error), so no toast on failure
  const dispute = (reason) => run("dispute", () => act(debitNoteService.dispute, id, { reason }), { success: ["Disputed", `${dn?.debitNoteNumber} is disputed by the supplier`], done: () => setDialog(null) });
  const agreed = (reason) => run("agreed", () => act(resolveDisputeOf, id, { action: "accept", reason }), { success: (r) => ["Accepted again", r?.message || `${dn?.debitNoteNumber} is accepted by the supplier`], done: () => setDialog(null) });
  const cancel = (reason) => run("cancel", () => act(debitNoteService.cancel, id, { reason }), { success: (r) => ["Cancelled", r?.message || `${dn?.debitNoteNumber} was cancelled`], done: () => setDialog(null) });
  const settle = (remarks) => run("settle", () => act(debitNoteService.settle, id, {
    settledAmount: round2(settlement.amount),
    settledAgainst: settlement.settledAgainst.trim(),
    settlementRemarks: remarks,
  }), {
    success: (r) => {
      const doc = r?.data?.data || r?.data || {};
      const left = round2((doc.totalAmount ?? dn?.totalAmount ?? 0) - (doc.settledAmount ?? 0));
      return ["Settlement recorded", doc.debitNoteStatus === "settled" || left <= 0 ? `${dn?.debitNoteNumber} is settled in full` : `${money(left)} still pending`];
    },
    done: () => setDialog(null),
  });

  // Remarks only (debitNote.service update): the dialog shows a failure itself
  const saveRemarks = (remarks) => run("remarks", () => act(debitNoteService.update, id, { remarks }), { success: ["Saved", "Remarks saved"], done: () => setDialog(null) });

  const openSettle = () => {
    setSettlement({ amount: pending > 0 ? String(pending) : "", settledAgainst: "" });
    setDialog("settle");
  };

  // ---------------------------------------------------------------- head
  // What the backend allows (debitNote.service): send: draft; accept / dispute: sent (dispute also accepted);
  // settle: sent / accepted / partially_settled; cancel: draft, or disputed with a reason (never once partly settled).
  // Remarks: on a debit note raised from a purchase return, in any state but cancelled (an "allow on submit" field);
  // a debit note made by hand (older notes) changes only while it is a draft
  const canEditRemarks = !!dn && status !== "cancelled" && dn.docstatus !== 2 && (!!dn.purchaseReturn || status === "draft") && can.update;
  const canSettle = ["sent", "accepted", "partially_settled"].includes(status) && can.settle && pending > 0;
  const canCancel = (status === "draft" || (status === "disputed" && !(dn?.settledAmount > 0))) && can.update;

  let primaryAction = null;
  let secondaryAction = null;
  const actionsMenu = [];
  if (dn) {
    if (["accepted", "partially_settled"].includes(status) && canSettle) primaryAction = { label: "Record settlement…", onClick: openSettle, shortcut: "mod+s" };
    if (canEditRemarks) secondaryAction = { label: "Edit remarks…", onClick: () => setDialog("remarks") };

    // Older notes only (debit notes are raised accepted): a draft is sent, a sent one is accepted by the supplier
    if (status === "draft" && can.update) actionsMenu.push({ label: busyKey === "send" ? "Sending…" : "Send to supplier", onClick: send });
    if (status === "sent" && can.update) actionsMenu.push({ label: busyKey === "accept" ? "Recording…" : "Supplier accepted", onClick: accept });
    if (["sent", "accepted"].includes(status) && can.update) actionsMenu.push({ label: "Supplier disputes…", onClick: () => setDialog("dispute"), danger: true });
    if (status === "sent" && canSettle) actionsMenu.push({ label: "Record settlement…", onClick: openSettle });
    if (status === "disputed" && can.update) actionsMenu.push({ label: "Supplier agreed after all…", onClick: () => setDialog("agreed") });
    if (canCancel) actionsMenu.push({ label: "Cancel…", onClick: () => setDialog("cancel"), danger: true });
  }

  const notice = dnNotice(dn, { canSend: status === "draft" && can.update, canSettle });

  // ---------------------------------------------------------------- fields
  const pr = objOf(dn?.purchaseReturn);
  const po = objOf(dn?.purchaseOrder);
  const grn = objOf(dn?.grn);
  const party = partyOf(dn);
  const supplierName = party.name;
  const link = (to, label) => <Link as={RouterLink} to={to} textDecoration="underline">{label}</Link>;
  const docLink = (docType, ref, raw, number) => (idOf(raw) ? link(viewUrlOf(docType, idOf(raw)), ref?.[number] || "Open") : null);
  const bank = dn?.bankDetails && Object.values(dn.bankDetails).some(Boolean) ? dn.bankDetails : null;
  // Only what a debit note's reader needs (owner 2026-11-16, as the GRN page): who owes, for which return, when, what
  // kind; the replacement and the settlement only once they exist. The supplier's GSTIN / email come from the supplier;
  // the PO and GRN are in the right panel's connections. (Three author's columns: poured evenly into two)
  const headerColumns = dn ? [
    [
      { name: "supplier", label: "Supplier", value: supplierName },
      { name: "purchaseReturn", label: "Purchase Return", display: docLink("purchaseReturn", pr, dn.purchaseReturn, "returnNumber") },
      { name: "debitNoteDate", label: "Date", value: formatDate(dn.debitNoteDate) },
      { name: "dueDate", label: "Due date", value: formatDate(dn.dueDate) },
    ],
    [
      { name: "debitNoteType", label: "Type", value: labelOf("debitNoteTypes", dn.debitNoteType) },
      { name: "isInterState", label: "GST", value: dn.isInterState ? "IGST (other state)" : "CGST + SGST" },
      // What was bought instead (re-order MR -> RFQ -> PO): this debit note stays on the original PO
      { name: "replacement", label: "Replacement purchase", hideEmpty: true, display: replacementLine(dn.replacement, link) },
    ],
    [
      { name: "settledAgainst", label: "Settled against", hideEmpty: true, value: dn.settledAgainst },
      { name: "settledDate", label: "Settled on", hideEmpty: true, value: dn.settledAmount > 0 ? formatDate(dn.settledDate) : "" },
      { name: "settledBy", label: "Settled by", hideEmpty: true, value: dn.settledAmount > 0 ? nameOf(dn.settledBy) : "" },
      { name: "settlementRemarks", label: "Settlement remarks", hideEmpty: true, value: dn.settlementRemarks },
      { name: "bankDetails", label: "Bank details", hideEmpty: true, value: bank ? [bank.bankName, bank.accountNumber ? `A/c ${bank.accountNumber}` : "", bank.transactionRef ? `Ref ${bank.transactionRef}` : "", bank.transactionDate ? formatDate(bank.transactionDate) : ""].filter(Boolean).join(" · ") : "" },
    ],
  ] : [];

  const items = dn?.items || [];
  const itemColumns = [
    { key: "description", label: "Description", render: (l) => <Text fontSize="sm" color="fg.default">{l.description}</Text> },
    { key: "quantity", label: "Qty", align: "right", render: (l) => formatQty(l.quantity, l.unit) },
    { key: "rate", label: "Rate", align: "right", render: (l) => formatRate(l.rate) },
    { key: "hsnCode", label: "HSN", render: (l) => l.hsnCode || "—" },
    { key: "gst", label: "GST", align: "right", render: (l) => `${l.gstPercent ?? 0}%` },
    { key: "amount", label: "Amount", align: "right", render: (l) => money(l.amount) },
  ];

  const totalRows = dn ? [
    { label: "Subtotal", value: dn.subtotal },
    ...(dn.isInterState
      ? [{ label: "IGST", value: dn.igstAmount }]
      : [{ label: "CGST", value: dn.cgstAmount }, { label: "SGST", value: dn.sgstAmount }]),
    { label: "Total", value: dn.totalAmount, strong: true },
    ...(dn.settledAmount > 0 ? [{ label: "Settled", value: dn.settledAmount }, { label: "Pending", value: pending, strong: true }] : []),
  ] : [];

  const history = dn?.settlementHistory || [];
  const historyColumns = [
    { key: "settledDate", label: "Date", render: (h) => formatDate(h.settledDate) },
    { key: "amount", label: "Amount", align: "right", render: (h) => money(h.amount) },
    { key: "settledAgainst", label: "Against", render: (h) => h.settledAgainst || "—" },
    { key: "settledBy", label: "By", render: (h) => nameOf(h.settledBy) || "—" },
    { key: "remarks", label: "Remarks", render: (h) => h.remarks || "—" },
  ];

  const details = dn && (
    <>
      <FieldSection>
        <FieldGrid mode="read" columns={headerColumns} />
      </FieldSection>
      <FieldSection label={`Items (${items.length})`} id="dn-items">
        <ItemsGrid mode="read" columns={itemColumns} rows={items} emptyText="No lines" />
        <Flex justify="flex-end" mt={3}>
          <Box minW={{ base: "100%", sm: "280px" }} maxW="360px">
            {totalRows.map((r) => (
              <Flex key={r.label} justify="space-between" py={1} borderTop={r.strong ? "1px solid" : undefined} borderColor="border.default">
                <Text fontSize="sm" color={r.strong ? "fg.default" : "fg.muted"} fontWeight={r.strong ? "medium" : "normal"}>{r.label}</Text>
                <Text fontSize="sm" color="fg.default" fontWeight={r.strong ? "medium" : "normal"}>{money(r.value)}</Text>
              </Flex>
            ))}
          </Box>
        </Flex>
      </FieldSection>
      <FieldSection label={`Settlements (${history.length})`} hidden={history.length === 0}>
        <ItemsGrid mode="read" columns={historyColumns} rows={history} rowKey={(h, i) => h._id || i} />
      </FieldSection>
      <FieldSection label="Remarks" hidden={!dn.remarks}>
        <FieldGrid mode="read" columns={[[{ name: "remarks", label: "Remarks", value: dn.remarks, type: "textarea" }]]} />
      </FieldSection>
    </>
  );

  // ---------------------------------------------------------------- connections (side panel)
  const connections = dn && (
    <ConnectionsPanel variant="side" groups={[
      { label: "Source", items: [
        { label: "Purchase Return", count: idOf(dn.purchaseReturn) ? 1 : 0, docs: idOf(dn.purchaseReturn) ? [{ label: pr?.returnNumber || "Open", to: viewUrlOf("purchaseReturn", idOf(dn.purchaseReturn)), status: pr?.returnStatus }] : [] },
        { label: "Goods Receipt Note", count: idOf(dn.grn) ? 1 : 0, docs: idOf(dn.grn) ? [{ label: grn?.grnNumber || "Open", to: viewUrlOf("grn", idOf(dn.grn)) }] : [] },
        { label: "Purchase Order", count: idOf(dn.purchaseOrder) ? 1 : 0, docs: idOf(dn.purchaseOrder) ? [{ label: po?.poNumber || "Open", to: viewUrlOf("po", idOf(dn.purchaseOrder)) }] : [] },
      ] },
      // The side panel shows no group names: the replacement chain's doctypes say "Re-order" themselves
      ...(dn.replacement ? [{ label: "Replacement", items: [
        { label: "Re-order MR", count: 1, docs: [{ label: dn.replacement.requisition.requisitionNo, to: viewUrlOf("mr", dn.replacement.requisition._id), status: dn.replacement.requisition.mrStatus }] },
        { label: "Re-order RFQ", count: dn.replacement.rfqs.length, docs: dn.replacement.rfqs.map((r) => ({ label: r.rfqNumber, to: viewUrlOf("rfq", r._id), status: r.rfqStatus })) },
        { label: "Re-order PO", count: dn.replacement.purchaseOrders.length, docs: dn.replacement.purchaseOrders.map((p) => ({ label: `${p.poNumber}${p.supplierName ? ` · ${p.supplierName}` : ""}`, to: viewUrlOf("po", p._id), status: p.poStatus })) },
        { label: "Re-order GRN", count: dn.replacement.grns.length, docs: dn.replacement.grns.map((g) => ({ label: g.grnNumber, to: viewUrlOf("grn", g._id), status: g.grnStatus })) },
      ] }] : []),
    ]} />
  );

  const tabs = dn ? [
    { key: "details", label: "Details", content: details },
  ] : [];

  // ---------------------------------------------------------------- side panel
  const meta = dn ? [
    { key: "created", text: `Created by ${nameOf(dn.createdBy) || "someone"}`, at: dn.createdAt },
    dn.sentToVendorAt && { key: "sent", text: `Sent to the supplier${nameOf(dn.sentToVendorBy) ? ` by ${nameOf(dn.sentToVendorBy)}` : ""}`, at: dn.sentToVendorAt },
    dn.vendorAcknowledgedAt && { key: "accepted", text: "Accepted by the supplier", at: dn.vendorAcknowledgedAt },
    status === "disputed" && { key: "disputed", text: "Disputed by the supplier", at: dn.updatedAt, comment: disputeReasonOf(dn) || undefined },
    dn.settledAmount > 0 && dn.settledDate && { key: "settled", text: `${status === "settled" ? "Settled" : "Partly settled"}${nameOf(dn.settledBy) ? ` by ${nameOf(dn.settledBy)}` : ""}`, at: dn.settledDate },
    dn.cancelledAt && { key: "cancelled", text: `Cancelled by ${nameOf(dn.cancelledBy) || "someone"}`, at: dn.cancelledAt, comment: dn.cancellationReason },
    dn.updatedAt && Math.abs(new Date(dn.updatedAt) - new Date(dn.createdAt)) > 10000 && { key: "edited", text: "Last changed", at: dn.updatedAt },
  ].filter(Boolean) : [];
  const sidePanelShown = useBreakpointValue({ base: false, lg: true }, { ssr: false });

  // ---------------------------------------------------------------- dialogs
  const settleAmountError = () => {
    const amount = round2(settlement.amount);
    if (!amount || amount <= 0) return "Enter the amount settled (more than 0)";
    if (amount > pending) return `The amount cannot exceed the pending ${money(pending)}`;
    return "";
  };
  const dialogProps = useMemo(() => ({
    cancel: {
      title: `Cancel ${dn?.debitNoteNumber}?`,
      prompt: status === "disputed"
        ? "This cannot be undone. The debit note is withdrawn and its purchase return opens again for the supplier's decision (replacement or a new debit note); the PO waits for the rejected quantity again."
        : "This cannot be undone. The draft is cancelled and nothing is claimed from the supplier.",
      placeholder: status === "disputed" ? "Why is it withdrawn? (at least 5 characters)" : "Reason (optional)",
      confirmLabel: "Cancel debit note", closeLabel: "Keep", colorScheme: "red", minLength: status === "disputed" ? 5 : 0, onConfirm: cancel,
    },
    dispute: {
      title: `${supplierName || "The supplier"} disputes ${dn?.debitNoteNumber}?`,
      prompt: "Recorded by staff, for an answer that came by phone or mail. The reason is kept with the debit note; nothing changes on the purchase return until the dispute is settled.",
      placeholder: "What does the supplier dispute? (at least 5 characters)",
      confirmLabel: "Mark as disputed", colorScheme: "red", minLength: 5, onConfirm: dispute,
    },
    agreed: {
      title: `${supplierName || "The supplier"} agreed to ${dn?.debitNoteNumber}?`,
      prompt: "The dispute is settled and the debit note is accepted again, ready to be settled against the supplier's next bill or a payment.",
      placeholder: "Note for the record (optional)",
      confirmLabel: "Mark as accepted", colorScheme: "green", minLength: 0, onConfirm: agreed,
    },
    settle: {
      title: `Record a settlement on ${dn?.debitNoteNumber}`,
      prompt: `${money(pending)} is pending. A part can be recorded now and the rest later; the note is settled once the full amount is in.`,
      placeholder: "Remarks (optional)",
      confirmLabel: "Record settlement", colorScheme: "green", minLength: 0, onConfirm: settle, validate: settleAmountError,
    },
  }), [dn?.debitNoteNumber, supplierName, status, pending, settlement]); // eslint-disable-line react-hooks/exhaustive-deps
  const current = dialog ? dialogProps[dialog] : null;

  // ---------------------------------------------------------------- render
  if (!dn) {
    const notFound = docQuery.query?.isError;
    return (
      <Center minH="240px" flexDirection="column" gap={3}>
        {notFound ? (
          <>
            <Text fontSize="sm" color="fg.muted">{getErrorMessage(docQuery.query.error, "Debit Note not found.")}</Text>
            <Button size="sm" variant="secondary" onClick={() => navigate(BASE)}>Back to Debit Notes</Button>
          </>
        ) : <Spinner size="md" color="fg.subtle" />}
      </Center>
    );
  }

  return (
    <>
      <DocPage
        // ERPNext's desk look, as the GRN page (owner 2026-11-16), with its right panel kept (history, connections); the
        // numbered steps on top
        look="erp"
        breadcrumbs={[{ label: "Inventory" }, { label: "Debit Note", to: BASE }]}
        steps={(
          <Box px={{ base: 2, md: "36px" }} pt="15px">
            <StepBar stepView={stepView} docType="debitNote" currentStatus={status} steps={displayStepsFor("debitNote", status)} doc={dn} />
          </Box>
        )}
        title={dn.debitNoteNumber}
        subtitle={supplierName || undefined}
        indicator={<StatusIndicator docType="debitNote" doc={dn} size="md" />}
        primaryAction={primaryAction}
        secondaryAction={secondaryAction}
        actionsMenu={actionsMenu}
        busy={!!busyKey}
        notice={notice}
        stepBar={<StepBar stepView={stepView} docType="debitNote" currentStatus={status} steps={displayStepsFor("debitNote", status)} doc={dn} />}
        tabs={tabs}
        meta={meta}
        sideBelow={connections}
        activity={(
          <>
            <DocTimeline docId={id} testId="dn-comments" commentsOnly />
            <ActivityFeed docType="debitNote" docId={id} queryKey={[...qk.inventory.debitNote.detail(id), "activity"]} hideTypes={sidePanelShown ? HIDDEN_WITH_SIDE_PANEL : undefined} />
          </>
        )}
      />

      {dialog === "remarks" && (
        <RemarksDialog initial={dn.remarks} onSave={saveRemarks} onClose={() => setDialog(null)} isLoading={busyKey === "remarks"} />
      )}

      {current && (
        <ReasonDialog
          isOpen
          title={current.title}
          prompt={current.prompt}
          placeholder={current.placeholder}
          confirmLabel={current.confirmLabel}
          closeLabel={current.closeLabel || "Back"}
          colorScheme={current.colorScheme}
          minLength={current.minLength}
          validate={current.validate}
          isLoading={!!busyKey}
          onConfirm={current.onConfirm}
          onClose={() => !busyKey && setDialog(null)}
        >
          {dialog === "settle" && (
            <>
              <FormControl mb={3} isRequired>
                <FormLabel fontSize="xs" mb={1}>Amount settled (₹)</FormLabel>
                <Input
                  size="sm"
                  type="number"
                  min={0}
                  max={pending}
                  step="0.01"
                  value={settlement.amount}
                  onChange={(e) => setSettlement((s) => ({ ...s, amount: e.target.value }))}
                />
              </FormControl>
              <FormControl mb={3}>
                <FormLabel fontSize="xs" mb={1}>Settled against</FormLabel>
                <Input
                  size="sm"
                  value={settlement.settledAgainst}
                  onChange={(e) => setSettlement((s) => ({ ...s, settledAgainst: e.target.value }))}
                  placeholder="Supplier bill no., payment or credit note reference"
                  maxLength={200}
                />
              </FormControl>
            </>
          )}
        </ReasonDialog>
      )}
    </>
  );
}

const HIDDEN_WITH_SIDE_PANEL = ["created", "edited"];
