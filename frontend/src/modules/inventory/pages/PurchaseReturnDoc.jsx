import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link as RouterLink, useNavigate, useParams } from "react-router-dom";
import {
  Alert, AlertIcon, Box, Button, Center, Checkbox, Flex, FormControl, FormHelperText, FormLabel, Input, Link,
  Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Progress, Radio, RadioGroup,
  Select, SimpleGrid, Spinner, Stack, Text, Textarea, useBreakpointValue,
} from "@chakra-ui/react";
import { qk, useDocActions, getErrorMessage } from "../../../api/query";
import { purchaseReturnService, vendorRFQService } from "../../../api/services/inventoryModule.service";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import {
  DocPage, StatusIndicator, FieldSection, FieldGrid, ItemsGrid, ConnectionsPanel, ActivityFeed,
  formatDate, formatDateTime, formatNumber, formatQty, formatMoney, formatRate,
} from "../../../shared/doc";
import { humanizeServerMessage } from "../../../shared/doc/docNames";
import { ReasonDialog, RejectedReviewDialog, StepBar } from "../components";
import DocTimeline from "../../../shared/doc/DocTimeline";
import useStepView from "../hooks/useStepView";
import { getStepForStatus, reachedStepOf, displayStepsFor } from "../utils/stepView.js";
import { viewUrlOf } from "../utils/docLifecycle";
import { priceTaxableLines, round2 } from "../utils/gstEngine";
import useInventoryEnums from "../hooks/useInventoryEnums";
import useWhatsAppOn, { WHATSAPP_OFF } from "../hooks/useWhatsAppOn";
import { companyTimeZone } from "../../../utils/companyTime";

const BASE = "/admin/inventory/purchase-return";
const money = formatMoney;
/** "damaged_in_transit" -> "Damaged in transit" (for a value the enums do not label) */
const sentence = (v) => (v ? v.charAt(0).toUpperCase() + v.slice(1) : "");
const nameOf = (u) => (u && typeof u === "object" ? u.name || u.userName || u.email : "") || "";
const idOf = (v) => (v && typeof v === "object" ? v._id : v) || null;
const todayIso = () => new Date().toLocaleDateString("en-CA", { timeZone: companyTimeZone() });
const plusDaysIso = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: companyTimeZone() });
const daysUntil = (v) => Math.round((new Date(String(v).slice(0, 10)) - new Date(todayIso())) / 864e5);
/** "1,200 Sheets, 5 kg": the return quantity per unit */
const qtyText = (items) => {
  const units = {};
  (items || []).forEach((i) => { units[i.unit] = (units[i.unit] || 0) + (Number(i.returnQty) || 0); });
  return Object.entries(units).map(([u, q]) => formatQty(q, u)).join(", ");
};
const whatsappNumber = (phone) => {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 12 && digits.startsWith("91")) return digits;
  return "";
};
/** "3 days left" / "Due today" / "2 days late" for a promised date */
const dueText = (left) => (left === null ? "" : left < 0 ? `${-left} day${left === -1 ? "" : "s"} late` : left === 0 ? "due today" : `${left} day${left === 1 ? "" : "s"} left`);
const DONE = ["closed", "replacement_received", "credit_received"];

/**
 * Notice line of a purchase return (UI standard §3.2): where the return stands and what is expected next.
 */
const REVIEW_ACTIONS = { accepted: "Kept (use as is)", retest: "Sent to retest", scrapped: "Scrapped", retest_passed: "Passed the retest (kept)", retest_failed: "Failed the retest (to return)" };

/**
 * What the debit note will be raised at if recorded now: the goods still owed at the return's receipt figures (the
 * server's debitNotePreview, same calculation as the debit note) + the recovered charges typed, priced together by
 * the GST engine like the debit note. Without a preview (an older server): the return value, charges on top.
 */
const debitNoteAmountOf = (pr, freight, unloading) => {
  const preview = pr?.debitNotePreview;
  const charges = [Number(freight) || 0, Number(unloading) || 0].filter((v) => v > 0).map((v) => ({ amount: round2(v), gstPercent: preview?.chargesGstPercent ?? 0 }));
  if (!preview) return round2((pr?.totalAmount || 0) + charges.reduce((t, c) => t + c.amount, 0));
  return priceTaxableLines([...(preview.lines || []), ...charges], { isInterState: !!preview.isInterState, roundOff: !!preview.roundOff }).totalAmount;
};

/** The supplier's name as on the return (its copy from when it was made); older returns: the supplier master */
const supplierNameOf = (pr) => pr?.supplierSnapshot?.name || pr?.supplier?.supplierName || "";

const prNotice = (pr, { labelOf, can }) => {
  if (!pr) return null;
  const s = pr.returnStatus;
  const supplier = supplierNameOf(pr) || "the supplier";
  const decision = pr.decision?.type ? pr.decision : null;
  const dn = pr.debitNote && typeof pr.debitNote === "object" ? pr.debitNote : null;
  const mr = pr.urgentRequisition && typeof pr.urgentRequisition === "object" ? pr.urgentRequisition : null;
  if (s === "cancelled") {
    const how = pr.disposition ? `the goods were ${labelOf("returnDispositions", pr.disposition).toLowerCase()}` : "";
    return { color: "red", text: `Cancelled${nameOf(pr.cancelledBy) ? ` by ${nameOf(pr.cancelledBy)}` : ""}${pr.cancelledAt ? ` on ${formatDate(pr.cancelledAt)}` : ""}${how ? `, ${how}` : ""}${pr.cancellationReason ? `: ${pr.cancellationReason}` : ""}.` };
  }
  const retest = (pr.items || []).filter((i) => (i.retestQty || 0) > 0);
  if (retest.length) {
    return { color: "orange", text: `${retest.map((i) => `${formatNumber(i.retestQty)} ${i.unit} ${i.itemName}`).join(", ")} sent to retest: Quality Check records the result, then the rest can be sent to ${supplier}.` };
  }
  if (s === "closed" && (pr.items || []).some((i) => (i.keptQty || 0) > 0 || (i.scrappedQty || 0) > 0) && !(pr.items || []).some((i) => (i.returnQty || 0) > 0)) {
    return { color: "green", text: `${pr.dispositionRemarks || "Nothing to return after review"}. Nothing goes back to ${supplier}.` };
  }
  // Excess return: rejected goods beyond what the PO still needs (over-receipt) only go back; nothing is replaced,
  // debited or re-ordered, so there is no supplier decision to record
  if (pr.returnType === "excess" && !decision && s !== "disputed") {
    const excess = (pr.items || []).filter((i) => (i.excessQty || 0) > 0).map((i) => `${formatNumber(i.excessQty)} ${i.unit} ${i.itemName}`).join(", ");
    return s === "closed"
      ? { color: "green", text: `Beyond the order${excess ? ` (${excess})` : ""}: the goods went back to ${supplier}; nothing was replaced, debited or re-ordered.` }
      : { color: "orange", text: `Beyond the order${excess ? ` (${excess})` : ""}: the goods only go back to ${supplier} (nothing to replace, debit or re-order). ${pr.dispatchDate ? "" : "Record when they leave (Goods dispatched)."}`.trim() };
  }
  if (s === "disputed") {
    const d = pr.supplierDispute || {};
    // Goods already back with the supplier cannot be kept: only "uphold" is left (the server refuses "accept")
    const next = pr.dispatchDate
      ? `The goods were already sent back on ${formatDate(pr.dispatchDate)}, so they cannot be kept: ${can.resolve ? "uphold the rejection." : "waiting for the buyer to uphold the rejection."}`
      : can.resolve ? "Uphold the rejection, or accept it and keep the goods." : "Waiting for the buyer to uphold the rejection or accept the dispute.";
    return { color: "red", text: `${d.byName || supplier} disputed the rejection${d.at ? ` on ${formatDate(d.at)}` : ""}${d.reason ? `: "${d.reason}"` : ""}. ${next}` };
  }
  if (s === "draft" || s === "submitted") {
    return { color: "blue", text: `${qtyText(pr.items) || "Goods"} (${money(pr.totalAmount)}) were rejected at the quality check on ${pr.grn?.grnNumber || "the GRN"} and are in quarantine. ${can.update ? `Send this to ${supplier} to choose replacement or debit note.` : "Not sent to the supplier yet."}` };
  }
  if (s === "sent_to_vendor" || s === "acknowledged") {
    const upheld = pr.supplierDispute?.resolution === "upheld" ? ` The rejection was upheld${pr.supplierDispute.resolvedAt ? ` on ${formatDate(pr.supplierDispute.resolvedAt)}` : ""}; the supplier is asked again.` : "";
    return { color: "orange", text: `Sent to ${supplier}${pr.sentToVendorAt ? ` on ${formatDate(pr.sentToVendorAt)}` : ""}, waiting for them to choose replacement or debit note on their link.${upheld}${can.resolve ? " If they answer by phone or email, record the decision here." : ""}` };
  }
  if (s === "replacement_pending") {
    const left = decision?.promisedDate ? daysUntil(decision.promisedDate) : null;
    const expected = pr.replacement?.expectedQty || 0;
    const received = pr.replacement?.receivedQty || 0;
    const dispatch = pr.dispatchDate ? ` Rejected goods sent back on ${formatDate(pr.dispatchDate)}${pr.dispatchChallanNo ? ` (challan ${pr.dispatchChallanNo})` : ""}.` : " The rejected goods have not been sent back yet.";
    return { color: left !== null && left < 0 ? "orange" : "blue", text: `${supplier} will replace the goods${decision?.promisedDate ? ` by ${formatDate(decision.promisedDate)}${left !== null ? ` (${dueText(left)})` : ""}` : ""}; ${formatNumber(received)} of ${formatNumber(expected)} received so far. Make a normal GRN against ${pr.purchaseOrder?.poNumber || "the PO"} when they arrive.${dispatch}` };
  }
  if (s === "debit_note_raised") {
    const segments = [`${supplier} accepted a debit note: `];
    if (dn) segments.push({ label: dn.debitNoteNumber || "Debit note", to: viewUrlOf("debitNote", dn._id) }, ` for ${money(dn.totalAmount)} (${labelOf("statuses.debitNote", dn.debitNoteStatus) || "open"}).`);
    else segments.push("the debit note is being raised.");
    if (mr) segments.push(" Urgent requisition ", { label: mr.requisitionNo || "MR", to: viewUrlOf("mr", mr._id) }, ` (${labelOf("statuses.mr", mr.mrStatus)}) buys the quantity from another supplier.`);
    if (pr.dispatchDate) segments.push(` Goods sent back on ${formatDate(pr.dispatchDate)}.`);
    // The return closes when the debit note is settled AND the goods have left (whichever comes last)
    else if (dn?.debitNoteStatus === "settled") segments.push(" The debit note is settled; the return closes once the rejected goods are dispatched (they are still in quarantine).");
    else segments.push(" The rejected goods have not been sent back yet.");
    return { color: dn?.debitNoteStatus === "settled" && !pr.dispatchDate ? "orange" : "blue", segments };
  }
  if (s === "replacement_received") return { color: "green", text: `Replacement received in full${pr.replacement?.receivedAt ? ` on ${formatDate(pr.replacement.receivedAt)}` : ""}. This return is complete.` };
  if (s === "credit_received") return { color: "green", text: "Credit received from the supplier. This return is complete." };
  if (s === "closed") {
    if (!pr.dispatchDate) return { color: "orange", text: `Closed${pr.closedAt ? ` on ${formatDate(pr.closedAt)}` : ""}, but the rejected goods were never recorded as sent back. Record "Goods dispatched" when they leave.` };
    if (dn) return { color: "green", segments: ["Debit note ", { label: dn.debitNoteNumber || "Debit note", to: viewUrlOf("debitNote", dn._id) }, ` settled${pr.closedAt ? ` on ${formatDate(pr.closedAt)}` : ""}. This return is closed.`] };
    return { color: "green", text: `Closed${pr.closedAt ? ` on ${formatDate(pr.closedAt)}` : ""}.` };
  }
  return null;
};

/**
 * Purchase Return document page (UI standard §3): /admin/inventory/purchase-return/:id. One URL per return;
 * every action (send, supplier's decision, dispatch, switch to debit note, dispute, cancel) lives in the sticky
 * head and keeps the user on the document. Opened automatically when a GRN's quality check rejects goods.
 */
export default function PurchaseReturnDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { showSuccess, showError, showWarning } = useCustomToast();
  // Decision choices, rejection reasons, dispositions and linked-document statuses come from the server
  const { labelOf, offered } = useInventoryEnums();

  const can = {
    update: hasPermission("purchaseReturn_update"),
    resolve: hasPermission("purchaseReturn_resolve"),
    rfq: hasPermission("vendorRFQ_create"),
  };

  // ---------------------------------------------------------------- data
  // The full return (GRN, PO, debit note, urgent MR) under the key the breadcrumb reads; every action
  // invalidates it, so the page follows the return to its new state
  const prQuery = useQuery({
    queryKey: qk.inventory.purchaseReturn.extra("full", id),
    queryFn: async ({ signal }) => (await purchaseReturnService.getFull(id, { signal }))?.data ?? null,
    enabled: !!id,
    meta: { silent: true },
  });
  const pr = prQuery.data ?? null;
  const status = pr?.returnStatus || "draft";
  const decision = pr?.decision?.type ? pr.decision : null;
  const isDraft = ["draft", "submitted"].includes(status);
  const isCancelled = status === "cancelled";
  const isSent = !!pr && !isDraft && !isCancelled;

  // Whether the server can email the supplier (SMTP + public link set up) and the supplier has an address
  const channelQuery = useQuery({
    queryKey: qk.inventory.rfq.extra("emailStatus"),
    queryFn: async () => (await vendorRFQService.getEmailStatus())?.data ?? null,
    enabled: !!pr && !isCancelled && !DONE.includes(status),
    staleTime: 5 * 60 * 1000,
    meta: { silent: true },
  });
  // Contact details (email / phone to reach the supplier) are the master's, as they are now; its name is the return's
  const supplier = { ...(pr?.supplier || {}), supplierName: supplierNameOf(pr) };
  const supplierEmail = supplier.email || supplier.concernPersonEmail || "";
  const canEmail = !!channelQuery.data?.canEmail && !!supplierEmail;

  // Step: 1 rejected goods, 2 supplier's decision, 3 settlement, 4 = all done (a dispute is still step 2)
  const currentStep = status === "disputed" ? 2 : getStepForStatus(status, "purchaseReturn");
  const stepView = useStepView({
    currentStep,
    maxStep: 3,
    reachedStep: reachedStepOf("purchaseReturn", pr),
    isCancelled,
    isCreate: false,
    loaded: !!pr,
    isDirty: false,
  });
  const steps = displayStepsFor("purchaseReturn", status);
  if (decision) steps[2].label = decision.type === "replacement" ? "Replacement" : "Debit Note";

  // ---------------------------------------------------------------- actions
  const act = useDocActions(qk.inventory.purchaseReturn, null, "purchaseReturn");
  const [busy, setBusy] = useState(null);
  const whatsappOn = useWhatsAppOn();
  const [dialog, setDialog] = useState(null); // { kind: "send" | "decision" | "goods", ...fields, error }
  const [reasonDialog, setReasonDialog] = useState(null); // "cancel" | "switch" | "dispute"
  const [disposition, setDisposition] = useState("");
  const [disputeAction, setDisputeAction] = useState("");
  const [reviewOpen, setReviewOpen] = useState(false);

  const errorText = (error) => getErrorMessage(error, "Something went wrong");
  const run = async (key, fn) => {
    if (busy) return;
    setBusy(key);
    try {
      await fn();
    } catch (error) {
      if (dialog) setDialog((d) => (d ? { ...d, error: errorText(error) } : d));
      else showError("Not done", errorText(error));
    } finally {
      setBusy(null);
    }
  };
  const done = (res, title = "Done") => {
    setDialog(null);
    if (stepView.isViewingPast) stepView.backToCurrent(); // follow the return to its new step
    showSuccess(title, res?.message);
  };

  const copyLink = () => run("copy", async () => {
    const res = await purchaseReturnService.getSupplierLink(pr._id);
    try {
      await navigator.clipboard.writeText(res.data.url);
      showSuccess("Link copied", "Send it to the supplier. It opens their return page.");
    } catch {
      showWarning("Copy this link", res.data.url);
    }
  });
  const shareWhatsApp = () => run("wa", async () => {
    const res = await purchaseReturnService.getSupplierLink(pr._id);
    const text = `Dear ${supplier.supplierName || "Supplier"}, ${qtyText(pr.items)} from our PO ${pr.purchaseOrder?.poNumber || ""} did not pass our quality check (return ${pr.returnNumber}, ${money(pr.totalAmount)}). Please choose replacement or debit note here: ${res.data.url}`;
    window.open(`https://wa.me/${whatsappNumber(supplier.concernPersonPhoneNo || supplier.phoneNo)}?text=${encodeURIComponent(text)}`, "_blank", "noopener,noreferrer");
  });
  const resend = () => run("resend", async () => done(await act(purchaseReturnService.resendEmail, pr._id), "Email sent"));
  const remind = () => run("remind", async () => done(await act(purchaseReturnService.remind, pr._id), "Reminder sent"));

  // Dialogs with their own fields (send, decision, goods dispatched): a Modal; the reason-only ones: ReasonDialog
  const openSend = () => setDialog({ kind: "send", sendVia: canEmail ? "email" : "manual", note: "" });
  // Debit note: freight / unloading paid on the rejected goods, recovered from the supplier (prefilled with the
  // PO's freight share from the server; editable; 0 = nothing recovered)
  const openDecision = () => setDialog({ kind: "decision", type: "", promisedDate: "", byName: supplier.concernPersonName || "", remarks: "", confirm: false, freight: String(pr.proposedRecoveredCharges?.freight || 0), unloading: String(pr.proposedRecoveredCharges?.unloading || 0) });
  const openGoods = () => setDialog({ kind: "goods", dispatchDate: todayIso() });
  const openCancel = () => { setDisposition(""); setReasonDialog("cancel"); };
  const openSwitch = () => setReasonDialog("switch");
  const openDispute = () => { setDisputeAction(""); setReasonDialog("dispute"); };

  const submitDialog = () => {
    const d = dialog;
    if (!d) return null;
    if (d.kind === "send") {
      return run("dialog", async () => done(await act(purchaseReturnService.sendToVendor, pr._id, { sendVia: d.sendVia, note: d.note?.trim() || undefined }), "Sent"));
    }
    if (d.kind === "decision") {
      if (!d.type) return setDialog({ ...d, error: "Choose replacement or debit note" });
      if (d.type === "replacement" && !d.promisedDate) return setDialog({ ...d, error: "Enter the date the replacement will arrive" });
      if (d.type === "debit_note" && !d.confirm) return setDialog({ ...d, error: "Tick that the supplier accepted the debit note amount" });
      return run("dialog", async () => done(await act(purchaseReturnService.recordDecision, pr._id, {
        type: d.type, promisedDate: d.type === "replacement" ? d.promisedDate : undefined, byName: d.byName?.trim() || undefined, remarks: d.remarks?.trim() || undefined,
        ...(d.type === "debit_note" ? { recoveredCharges: { freight: Number(d.freight) || 0, unloading: Number(d.unloading) || 0 } } : {}),
      }), "Decision recorded"));
    }
    if (d.kind === "goods") {
      return run("dialog", async () => done(await act(purchaseReturnService.recordGoodsReturned, pr._id, {
        dispatchDate: d.dispatchDate || todayIso(), dispatchChallanNo: d.challan?.trim(), vehicleNumber: d.vehicle?.trim(), transporterName: d.transporter?.trim(), lrNumber: d.lr?.trim(),
      }), "Dispatch recorded"));
    }
    return null;
  };

  // ReasonDialog actions throw on failure so the dialog shows the error inline
  const cancelReturn = async (reason) => {
    setBusy("reason");
    try {
      const res = await act(purchaseReturnService.cancel, pr._id, { reason, disposition });
      setReasonDialog(null);
      showSuccess("Return cancelled", res?.message || `${pr.returnNumber} was cancelled`);
    } finally {
      setBusy(null);
    }
  };
  const switchToDebitNote = async (reason) => {
    setBusy("reason");
    try {
      const res = await act(purchaseReturnService.switchToDebitNote, pr._id, reason);
      setReasonDialog(null);
      if (stepView.isViewingPast) stepView.backToCurrent();
      showSuccess("Switched to debit note", res?.message);
    } finally {
      setBusy(null);
    }
  };
  const resolveDispute = async (reason) => {
    setBusy("reason");
    try {
      const res = await act(purchaseReturnService.resolveSupplierDispute, pr._id, { accept: disputeAction === "accept", reason });
      setReasonDialog(null);
      showSuccess(disputeAction === "accept" ? "Goods kept" : "Rejection upheld", res?.message);
    } finally {
      setBusy(null);
    }
  };

  // ---------------------------------------------------------------- head
  const dn = pr?.debitNote && typeof pr.debitNote === "object" ? pr.debitNote : null;
  const mr = pr?.urgentRequisition && typeof pr.urgentRequisition === "object" ? pr.urgentRequisition : null;
  const items = pr?.items || [];
  const replacementMissing = items.reduce((s, i) => s + Math.max(0, (i.returnQty || 0) - (i.replacedQty || 0)), 0);
  const left = decision?.promisedDate ? daysUntil(decision.promisedDate) : null;
  // Goods beyond the order only go back: no replacement / debit note choice (purchaseReturnFlow returnType 'excess')
  const excessOnly = pr?.returnType === "excess";
  const waiting = ["sent_to_vendor", "acknowledged"].includes(status) && !decision && !excessOnly;
  // The goods physically left the store: any time after sending, once (R10); a return closed without it (before
  // the rule that a debit-note return closes only after dispatch) can still take it
  // Only while goods are left to go back (the server refuses a dispatch once review kept / scrapped everything)
  const leftToReturn = (pr?.items || []).some((it) => (Number(it.returnQty) || 0) > 0);
  const canDispatch = isSent && !pr?.dispatchDate && can.update && leftToReturn;
  const dispatched = !!pr?.dispatchDate;
  // Cancelling is only possible before the return is sent (the server refuses it afterwards)
  const retestOpen = items.some((i) => (i.retestQty || 0) > 0);
  const canCancel = isDraft && (can.update || can.resolve) && !retestOpen;
  const canReview = ["draft", "submitted", "sent_to_vendor", "acknowledged"].includes(status) && !pr?.dispatchDate && can.resolve
    && items.some((i) => (i.returnQty || 0) - (i.replacedQty || 0) > 0);

  let primaryAction = null;
  let secondaryAction = null;
  const actionsMenu = [];
  const groups = [];
  const menu = [];
  if (pr) {
    if (isDraft && can.update && !retestOpen && items.some((i) => (i.returnQty || 0) > 0)) primaryAction = { label: "Send to supplier…", onClick: openSend, shortcut: "mod+s" };
    // Like Send: no decision while part of the goods is being re-tested (the server refuses it until the result is in)
    else if (waiting && can.resolve && !retestOpen) primaryAction = { label: "Record supplier's decision…", onClick: openDecision, shortcut: "mod+s" };
    else if (status === "disputed" && can.resolve) primaryAction = { label: "Resolve dispute…", onClick: openDispute, shortcut: "mod+s" };
    const dispatchIsPrimary = !primaryAction && canDispatch && (status === "replacement_pending" || status === "closed" || (status === "debit_note_raised" && dn?.debitNoteStatus === "settled"));
    if (dispatchIsPrimary) primaryAction = { label: "Goods dispatched…", onClick: openGoods, shortcut: "mod+s" };

    // Material review: keep (use as is) / retest / scrap part of the rejected goods, before the supplier decides and
    // before they leave; a retest only before the return is sent
    if (canReview) actionsMenu.unshift({ label: "Review rejected goods…", onClick: () => setReviewOpen(true) });
    // A decision can also be recorded before sending (the supplier answered a phone call)
    if (isDraft && can.resolve && !retestOpen && !excessOnly) actionsMenu.push({ label: "Record supplier's decision…", onClick: openDecision });
    if (canDispatch && !dispatchIsPrimary) actionsMenu.push({ label: "Goods dispatched…", onClick: openGoods });
    if (status === "replacement_pending" && can.update && canEmail) actionsMenu.push({ label: busy === "remind" ? "Sending reminder…" : "Remind supplier", onClick: remind });
    if (status === "replacement_pending" && can.resolve && replacementMissing > 0) actionsMenu.push({ label: "Switch to debit note…", onClick: openSwitch, danger: true });
    if (canCancel) actionsMenu.push({ label: "Cancel…", onClick: openCancel, danger: true });

    if (status === "debit_note_raised" && dn) secondaryAction = { label: "Open debit note", onClick: () => navigate(viewUrlOf("debitNote", dn._id)) };
    if (decision?.type === "debit_note" && mr?.mrStatus === "approved" && can.rfq) {
      groups.push({ label: "Create", items: [{ label: `RFQ for ${mr.requisitionNo || "the urgent requisition"}`, onClick: () => navigate(`/admin/inventory/vendor-rfq/new?mrId=${mr._id}`) }], isPrimary: !primaryAction && !actionsMenu.length });
    }

    // Sharing the supplier's link: once sent, until the supplier has answered
    if (isSent && !decision && can.update) {
      menu.push({ label: busy === "copy" ? "Copying link…" : "Copy supplier link", onClick: copyLink });
      if (whatsappNumber(supplier.concernPersonPhoneNo || supplier.phoneNo)) menu.push({ label: "Share on WhatsApp", onClick: shareWhatsApp, isDisabled: !whatsappOn, tooltip: WHATSAPP_OFF });
      if (canEmail) menu.push({ label: busy === "resend" ? "Sending email…" : "Email the supplier again", onClick: resend });
    }
  }

  const notice = prNotice(pr, { labelOf, can });

  // ---------------------------------------------------------------- fields
  const link = (to, label) => <Link as={RouterLink} to={to} textDecoration="underline">{label}</Link>;
  const grnId = idOf(pr?.grn);
  const poId = idOf(pr?.purchaseOrder);
  // Only what a return's reader needs (owner 2026-11-16, as the GRN page): who, from which receipt, when, what and how
  // much goes back, and what happens to the goods; the notes only when written. The PO is in the right panel's
  // connections. (Three author's columns: ERPNext's two-column form pours them evenly)
  const headerColumns = pr ? [
    [
      { name: "supplier", label: "Supplier", value: supplier.supplierName },
      { name: "grn", label: "Goods receipt", display: grnId ? link(viewUrlOf("grn", grnId), pr.grn?.grnNumber || "Open") : null },
      { name: "returnDate", label: "Return date", value: formatDate(pr.returnDate) },
    ],
    [
      { name: "returnType", label: "Return type", value: sentence(labelOf("returnTypes", pr.returnType)) },
      { name: "totalReturnQty", label: "Rejected quantity", value: qtyText(items) },
      // Priced for what is still to go back (returnQty: after kept / scrapped / re-tested goods), at the receipt rate
      { name: "totalAmount", label: "Value still to return", value: money(pr.totalAmount) },
    ],
    [
      { name: "disposition", label: "Rejected goods", value: labelOf("returnDispositions", pr.disposition) },
      { name: "dispositionRemarks", label: "Disposition note", hideEmpty: true, value: pr.dispositionRemarks },
      { name: "remarks", label: "Remarks", hideEmpty: true, value: pr.remarks, type: "textarea" },
    ],
  ] : [];

  const decisionColumns = pr && decision ? [[
    { name: "decisionType", label: "Supplier's choice", value: labelOf("returnDecisions", decision.type) },
    { name: "decisionAt", label: decision.via === "supplier_link" ? "Chosen on the supplier's page" : "Recorded by staff", value: `${formatDateTime(decision.at)}${decision.byName ? ` · ${decision.byName}` : ""}${decision.via !== "supplier_link" && nameOf(decision.by) ? ` (by ${nameOf(decision.by)})` : ""}` },
    { name: "promisedDate", label: "Replacement promised by", value: decision.type === "replacement" && decision.promisedDate ? `${formatDate(decision.promisedDate)}${status === "replacement_pending" && left !== null ? ` · ${dueText(left)}` : ""}` : "" },
    { name: "recoveredCharges", label: "Charges recovered", value: decision.type === "debit_note" && ((decision.recoveredCharges?.freight || 0) + (decision.recoveredCharges?.unloading || 0)) > 0 ? [decision.recoveredCharges.freight > 0 ? `Freight ${money(decision.recoveredCharges.freight)}` : "", decision.recoveredCharges.unloading > 0 ? `Unloading ${money(decision.recoveredCharges.unloading)}` : ""].filter(Boolean).join(" · ") : "" },
    { name: "decisionRemarks", label: "Supplier's remarks", value: decision.remarks },
    { name: "decisionHistory", label: "Earlier decision", fullWidth: true, value: (pr.decisionHistory || []).map((h) => `Replacement by ${formatDate(h.promisedDate)} (${formatDateTime(h.at)}) · changed ${formatDateTime(h.replacedAt)}: ${h.replacedBecause || ""}`).join("\n"), type: (pr.decisionHistory || []).length ? "textarea" : undefined },
  ]] : [];

  const replacementGrns = (pr?.replacement?.grns || []).map((g) => (typeof g === "object" ? g : { _id: g }));
  const replacementColumns = pr && decision?.type === "replacement" ? [[
    { name: "replacementReceived", label: "Received", value: `${formatNumber(pr.replacement?.receivedQty || 0)} of ${formatNumber(pr.replacement?.expectedQty || 0)}${pr.replacement?.receivedAt ? ` · complete ${formatDate(pr.replacement.receivedAt)}` : ""}` },
    { name: "replacementGrns", label: "Replacement GRNs", display: replacementGrns.length ? <Box>{replacementGrns.map((g, n) => <span key={g._id}>{n ? ", " : ""}{link(viewUrlOf("grn", g._id), g.grnNumber || "GRN")}</span>)}</Box> : null },
    { name: "reminders", label: "Reminders sent", value: pr.replacement?.reminderCount ? `${pr.replacement.reminderCount}${pr.replacement.lastReminderAt ? ` · last ${formatDateTime(pr.replacement.lastReminderAt)}` : ""}` : "" },
  ]] : [];

  const debitNoteColumns = pr && decision?.type === "debit_note" ? [[
    { name: "debitNote", label: "Debit note", display: dn ? link(viewUrlOf("debitNote", dn._id), dn.debitNoteNumber || "Open") : idOf(pr.debitNote) ? link(viewUrlOf("debitNote", idOf(pr.debitNote)), "Open") : null },
    { name: "debitNoteStatus", label: "Debit note status", value: labelOf("statuses.debitNote", dn?.debitNoteStatus) },
    { name: "debitNoteAmount", label: "Supplier owes us", value: dn ? money(dn.totalAmount) : "" },
    { name: "debitNoteSettled", label: "Settled / pending", value: dn ? `${money(dn.settledAmount)} / ${money(dn.pendingAmount ?? (dn.totalAmount - (dn.settledAmount || 0)))}` : "" },
    { name: "urgentRequisition", label: "Urgent requisition", display: mr ? link(viewUrlOf("mr", mr._id), mr.requisitionNo || "Open") : idOf(pr.urgentRequisition) ? link(viewUrlOf("mr", idOf(pr.urgentRequisition)), "Open") : null },
    { name: "urgentRequisitionStatus", label: "Requisition status", value: mr ? `${labelOf("statuses.mr", mr.mrStatus)} · to buy the quantity from another supplier` : "" },
  ]] : [];

  const dispatchColumns = pr?.dispatchDate ? [[
    { name: "dispatchDate", label: "Sent on", value: formatDate(pr.dispatchDate) },
    { name: "dispatchChallanNo", label: "Delivery challan", value: pr.dispatchChallanNo },
    { name: "transporterName", label: "Transporter", value: pr.transporterName },
    { name: "vehicleNumber", label: "Vehicle", value: pr.vehicleNumber },
    { name: "lrNumber", label: "LR number", value: pr.lrNumber },
  ]] : [];

  const sentText = !pr ? "" : pr.emailStatus === "sent" ? `Emailed to ${pr.emailTo} · ${formatDateTime(pr.emailSentAt)}${pr.emailCount > 1 ? ` · ${pr.emailCount} times` : ""}`
    : pr.emailStatus === "failed" ? `Email to ${pr.emailTo || "the supplier"} failed${pr.emailError ? `: ${pr.emailError}` : ""}`
      : pr.sentToVendorAt ? `Marked as sent · ${formatDateTime(pr.sentToVendorAt)}` : "Not sent yet";
  const communicationColumns = pr ? [[
    { name: "sent", label: "Sent to the supplier", value: sentText },
    { name: "opened", label: "Opened by the supplier", value: pr.supplierFirstViewedAt ? `${formatDateTime(pr.supplierLastViewedAt || pr.supplierFirstViewedAt)}${pr.supplierViewCount > 1 ? ` · ${pr.supplierViewCount} times` : ""}` : "Not opened yet" },
    { name: "answer", label: "Answer", value: decision ? `${labelOf("returnDecisions", decision.type)} · ${formatDateTime(decision.at)}` : status === "disputed" ? "Rejection disputed" : "Waiting" },
  ]] : [];

  const dispute = pr?.supplierDispute?.at ? pr.supplierDispute : null;
  const disputeColumns = dispute ? [[
    { name: "disputeBy", label: "Disputed by", value: `${dispute.byName || supplier.supplierName || "The supplier"} · ${formatDateTime(dispute.at)}` },
    { name: "disputeReason", label: "Supplier's reason", value: dispute.reason, type: "textarea" },
    { name: "disputeResolution", label: "Our answer", value: dispute.resolution ? `${dispute.resolution === "upheld" ? "Rejection upheld" : "Dispute accepted, goods kept"}${dispute.resolvedAt ? ` · ${formatDateTime(dispute.resolvedAt)}` : ""}${nameOf(dispute.resolvedBy) ? ` by ${nameOf(dispute.resolvedBy)}` : ""}${dispute.resolutionNote ? `: ${dispute.resolutionNote}` : ""}` : "" },
  ]] : [];

  const showReplaced = items.some((l) => (l.replacedQty || 0) > 0) || decision?.type === "replacement";
  const showShort = items.some((l) => (l.shortClosedQty || 0) > 0);
  const itemColumns = [
    { key: "item", label: "Item", render: (l) => (
      <Box>
        <Text fontSize="sm" color="fg.default">{l.itemName}</Text>
        {(l.specification || l.hsnCode) && <Text fontSize="xs" color="fg.subtle">{[l.specification, l.hsnCode ? `HSN ${l.hsnCode}` : ""].filter(Boolean).join(" · ")}</Text>}
      </Box>
    ) },
    { key: "rejectedQty", label: "Rejected", align: "right", render: (l) => formatQty(l.rejectedQty, l.unit) || "—" },
    { key: "returnQty", label: "To return", align: "right", render: (l) => formatQty(l.returnQty, l.unit) || "—" },
    // Rejected goods beyond what the PO still needs: only taken back (not replaced, debited or re-ordered)
    { key: "excessQty", label: "Beyond the order", align: "right", hidden: !items.some((l) => (l.excessQty || 0) > 0), render: (l) => (l.excessQty ? formatQty(l.excessQty, l.unit) : "—") },
    { key: "keptQty", label: "Kept (use as is)", align: "right", hidden: !items.some((l) => (l.keptQty || 0) > 0), render: (l) => (l.keptQty ? formatQty(l.keptQty, l.unit) : "—") },
    { key: "retestQty", label: "In retest", align: "right", hidden: !items.some((l) => (l.retestQty || 0) > 0), render: (l) => (l.retestQty ? formatQty(l.retestQty, l.unit) : "—") },
    { key: "scrappedQty", label: "Scrapped", align: "right", hidden: !items.some((l) => (l.scrappedQty || 0) > 0), render: (l) => (l.scrappedQty ? formatQty(l.scrappedQty, l.unit) : "—") },
    { key: "replacedQty", label: "Replaced", align: "right", hidden: !showReplaced, render: (l) => (l.replacedQty ? formatQty(l.replacedQty, l.unit) : "—") },
    { key: "shortClosedQty", label: "Closed short", align: "right", hidden: !showShort, render: (l) => (l.shortClosedQty ? formatQty(l.shortClosedQty, l.unit) : "—") },
    { key: "reason", label: "Reason", render: (l) => {
      const code = labelOf("rejectionReasons", l.rejectionReasonCode);
      return (
        <Box>
          <Text fontSize="sm">{code || l.rejectionReason || "—"}</Text>
          {code && l.rejectionReason && <Text fontSize="xs" color="fg.subtle">{l.rejectionReason}</Text>}
          {l.remarks && <Text fontSize="xs" color="fg.subtle">{l.remarks}</Text>}
        </Box>
      );
    } },
    { key: "rate", label: "Rate", align: "right", render: (l) => formatRate(l.rate) },
    { key: "gst", label: "GST", align: "right", render: (l) => `${l.gstPercent ?? 0}%` },
    { key: "amount", label: "Amount", align: "right", render: (l) => money(l.amount) },
  ];
  const interState = !!pr?.isInterState || (pr?.igstAmount || 0) > 0;
  const totals = pr ? [
    ["Value of goods", money(pr.subtotal)],
    ...(interState ? [["IGST", money(pr.igstAmount)]] : [["CGST", money(pr.cgstAmount)], ["SGST", money(pr.sgstAmount)]]),
    ["Total", money(pr.totalAmount), true],
  ] : [];

  const details = pr && (
    <>
      <FieldSection>
        <FieldGrid mode="read" columns={headerColumns} />
      </FieldSection>
      <FieldSection label={`Rejected items (${items.length})`} id="pr-items">
        <ItemsGrid mode="read" columns={itemColumns} rows={items} emptyText="No lines" />
        <Flex justify="flex-end" mt={3}>
          <Box minW={{ base: "100%", sm: "260px" }} fontSize="sm">
            {totals.map(([label, value, bold]) => (
              <Flex key={label} justify="space-between" py={1} borderTop={bold ? "1px solid" : undefined} borderColor="border.default" fontWeight={bold ? "medium" : "normal"} color={bold ? "fg.default" : "fg.muted"}>
                <Text>{label}</Text>
                <Text sx={{ fontVariantNumeric: "tabular-nums" }}>{value}</Text>
              </Flex>
            ))}
          </Box>
        </Flex>
      </FieldSection>
      <FieldSection label="Review of the rejected goods" hidden={!(pr.reviewLog || []).length}>
        <Box fontSize="sm">
          {(pr.reviewLog || []).map((r, i) => (
            <Flex key={r._id || i} gap={3} py={1} borderBottom="1px solid" borderColor="border.subtle" wrap="wrap">
              <Text minW="150px" color="fg.subtle">{formatDateTime(r.at)}</Text>
              <Text flex="1" minW="200px">
                <b>{REVIEW_ACTIONS[r.action] || r.action}</b>: {formatNumber(r.qty)} {r.unit} {r.itemName}{r.note ? ` · ${r.note}` : ""}
              </Text>
              <Text color="fg.subtle">{nameOf(r.by)}</Text>
            </Flex>
          ))}
        </Box>
      </FieldSection>
      <FieldSection label="Supplier's decision" hidden={!decision}>
        <FieldGrid mode="read" columns={decisionColumns} />
      </FieldSection>
      <FieldSection label="Replacement" hidden={decision?.type !== "replacement"}>
        <FieldGrid mode="read" columns={replacementColumns} />
        <Progress mt={3} size="sm" borderRadius="full" colorScheme="green" value={pr.replacement?.expectedQty ? (100 * (pr.replacement.receivedQty || 0)) / pr.replacement.expectedQty : 0} />
      </FieldSection>
      <FieldSection label="Debit note" hidden={decision?.type !== "debit_note"}>
        <FieldGrid mode="read" columns={debitNoteColumns} />
      </FieldSection>
      <FieldSection label="Goods sent back" hidden={!pr.dispatchDate}>
        <FieldGrid mode="read" columns={dispatchColumns} />
      </FieldSection>
      <FieldSection label="Supplier's dispute" hidden={!dispute}>
        <FieldGrid mode="read" columns={disputeColumns} />
      </FieldSection>
      <FieldSection label="Supplier communication" hidden={!isSent && !pr.sentToVendorAt && pr.emailStatus !== "failed"}>
        <FieldGrid mode="read" columns={communicationColumns} />
      </FieldSection>
    </>
  );

  // ---------------------------------------------------------------- connections (side panel)
  const resultGrns = [
    ...replacementGrns,
    ...(idOf(pr?.replacementGRN) && !replacementGrns.some((g) => String(g._id) === String(idOf(pr.replacementGRN))) ? [typeof pr.replacementGRN === "object" ? pr.replacementGRN : { _id: pr.replacementGRN }] : []),
  ];
  const connections = pr && (
    <ConnectionsPanel variant="side" groups={[
      { label: "Source", items: [
        { label: "Goods Receipt Note", count: grnId ? 1 : 0, docs: grnId ? [{ label: pr.grn?.grnNumber || "Open", to: viewUrlOf("grn", grnId) }] : [] },
        { label: "Purchase Order", count: poId ? 1 : 0, docs: poId ? [{ label: pr.purchaseOrder?.poNumber || "Open", to: viewUrlOf("po", poId), status: labelOf("statuses.po", pr.purchaseOrder?.poStatus) || undefined }] : [] },
      ] },
      { label: "Settlement", items: [
        { label: "Debit Note", count: idOf(pr.debitNote) ? 1 : 0, docs: idOf(pr.debitNote) ? [{ label: dn?.debitNoteNumber || "Open", to: viewUrlOf("debitNote", idOf(pr.debitNote)), status: labelOf("statuses.debitNote", dn?.debitNoteStatus) || undefined }] : [] },
        { label: "Replacement GRNs", count: resultGrns.length, docs: resultGrns.map((g) => ({ label: g.grnNumber || "GRN", to: viewUrlOf("grn", g._id) })) },
        { label: "Urgent Requisition", count: idOf(pr.urgentRequisition) ? 1 : 0, docs: idOf(pr.urgentRequisition) ? [{ label: mr?.requisitionNo || "Open", to: viewUrlOf("mr", idOf(pr.urgentRequisition)), status: labelOf("statuses.mr", mr?.mrStatus) || undefined }] : [] },
        { label: "Stock Adjustment", count: idOf(pr.stockAdjustment) ? 1 : 0, docs: idOf(pr.stockAdjustment) ? [{ label: pr.stockAdjustment?.adjustmentNumber || "Open", to: viewUrlOf("adjustment", idOf(pr.stockAdjustment)) }] : [] },
      ] },
    ]} />
  );

  const tabs = pr ? [
    { key: "details", label: "Details", content: details },
  ] : [];

  // ---------------------------------------------------------------- side panel
  const meta = pr ? [
    { key: "created", text: `Created by ${nameOf(pr.createdBy) || "the quality check"}`, at: pr.createdAt },
    pr.sentToVendorAt && { key: "sent", text: `Sent to the supplier${nameOf(pr.sentToVendorBy) ? ` by ${nameOf(pr.sentToVendorBy)}` : ""}`, at: pr.sentToVendorAt },
    dispute && { key: "disputed", text: `Rejection disputed by ${dispute.byName || "the supplier"}`, at: dispute.at, comment: dispute.reason },
    dispute?.resolvedAt && { key: "disputeResolved", text: dispute.resolution === "upheld" ? "Rejection upheld" : "Dispute accepted, goods kept", at: dispute.resolvedAt, comment: dispute.resolutionNote },
    decision && { key: "decided", text: decision.via === "supplier_link" ? `${decision.byName || "The supplier"} chose ${decision.type === "replacement" ? "replacement" : "a debit note"} on their page` : `Decision recorded${nameOf(decision.by) ? ` by ${nameOf(decision.by)}` : ""}`, at: decision.at, comment: decision.remarks },
    pr.dispatchDate && { key: "dispatched", text: "Goods sent back to the supplier", at: pr.dispatchDate },
    pr.replacement?.receivedAt && { key: "replaced", text: "Replacement received in full", at: pr.replacement.receivedAt },
    pr.closedAt && !pr.replacement?.receivedAt && { key: "closed", text: `Closed${nameOf(pr.closedBy) ? ` by ${nameOf(pr.closedBy)}` : ""}`, at: pr.closedAt },
    pr.cancelledAt && { key: "cancelled", text: `Cancelled by ${nameOf(pr.cancelledBy) || "someone"}`, at: pr.cancelledAt, comment: pr.cancellationReason },
    pr.updatedAt && Math.abs(new Date(pr.updatedAt) - new Date(pr.createdAt)) > 10000 && { key: "edited", text: "Last changed", at: pr.updatedAt },
  ].filter(Boolean) : [];
  const sidePanelShown = useBreakpointValue({ base: false, lg: true }, { ssr: false });

  // ---------------------------------------------------------------- dialogs
  const DIALOG_TITLES = pr ? {
    send: `Send ${pr.returnNumber} to ${supplier.supplierName || "the supplier"}`,
    decision: "Record the supplier's answer",
    goods: "Goods sent back to the supplier",
  } : {};
  const dialogButton = { send: dialog?.sendVia === "manual" ? "Mark as sent" : "Send email", decision: "Save answer", goods: "Save" };

  const dialogBody = () => {
    const d = dialog;
    const set = (patch) => setDialog({ ...d, ...patch, error: null });
    if (d.kind === "send") {
      return (
        <Stack spacing={4}>
          <RadioGroup value={d.sendVia} onChange={(v) => set({ sendVia: v })}>
            <Stack spacing={2}>
              <Box borderWidth="1px" borderRadius="md" px={3} py={2.5} borderColor={d.sendVia === "email" ? "blue.300" : "gray.200"} bg={d.sendVia === "email" ? "blue.50" : "transparent"} opacity={canEmail ? 1 : 0.6}>
                <Radio value="email" isDisabled={!canEmail}><Text fontSize="sm" fontWeight="600">Email the supplier</Text></Radio>
                <Text fontSize="xs" color="gray.600" ml={6}>Rejected items, reasons and value, with a link to choose replacement or debit note.{supplierEmail ? ` To ${supplierEmail}.` : ""}</Text>
                {!canEmail && <Text fontSize="xs" color="orange.600" ml={6}>{!supplierEmail ? "The supplier has no email address in the supplier master." : channelQuery.data ? "Email is not set up on the server." : "Could not check the email settings: reload the page."}</Text>}
              </Box>
              <Box borderWidth="1px" borderRadius="md" px={3} py={2.5} borderColor={d.sendVia === "manual" ? "blue.300" : "gray.200"} bg={d.sendVia === "manual" ? "blue.50" : "transparent"}>
                <Radio value="manual"><Text fontSize="sm" fontWeight="600">I will send it myself</Text></Radio>
                <Text fontSize="xs" color="gray.600" ml={6}>Share the link (copy / WhatsApp from the ⋯ menu), or record the supplier's answer when they call.</Text>
              </Box>
            </Stack>
          </RadioGroup>
          {d.sendVia === "email" && (
            <FormControl>
              <FormLabel fontSize="sm">Note to the supplier (optional)</FormLabel>
              <Textarea size="sm" rows={2} maxLength={1000} value={d.note} onChange={(e) => set({ note: e.target.value })} placeholder="e.g. The goods are kept ready for pickup at our store" />
            </FormControl>
          )}
        </Stack>
      );
    }
    if (d.kind === "decision") {
      return (
        <Stack spacing={4}>
          <Text fontSize="sm" color="gray.600">Use this when the supplier answers by phone or email. Suppliers can also answer on their own page.</Text>
          <FormControl isRequired>
            <FormLabel fontSize="sm">Supplier's choice</FormLabel>
            <Select size="sm" value={d.type} onChange={(e) => set({ type: e.target.value })} placeholder="Select…">
              {offered("returnDecisions").map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </Select>
          </FormControl>
          {d.type === "replacement" && (
            <FormControl isRequired>
              <FormLabel fontSize="sm">Replacement will reach us by</FormLabel>
              <Input size="sm" type="date" min={todayIso()} max={plusDaysIso(180)} value={d.promisedDate} onChange={(e) => set({ promisedDate: e.target.value })} />
              <FormHelperText fontSize="xs">{qtyText(items)} stays open on {pr.purchaseOrder?.poNumber} until the replacement is received.</FormHelperText>
            </FormControl>
          )}
          {d.type === "debit_note" && (
            <Box border="1px solid" borderColor="red.100" bg="red.50" borderRadius="md" p={3}>
              <Flex justify="space-between" align="baseline"><Text fontSize="sm" color="gray.700">Debit note amount</Text><Text fontSize="lg" fontWeight="700" color="red.700">{money(debitNoteAmountOf(pr, d.freight, d.unloading))}</Text></Flex>
              {pr.debitNotePreview && (
                <Text fontSize="xs" color="gray.600">
                  {`Goods ${money(pr.debitNotePreview.totalAmount)} (at the rate and GST they were received at)`}
                  {(Number(d.freight) || 0) + (Number(d.unloading) || 0) > 0 ? ` + recovered charges with GST ${pr.debitNotePreview.chargesGstPercent || 0}%` : ""}
                </Text>
              )}
              <Text fontSize="xs" color="gray.600" mt={1}>The debit note is raised, {qtyText(items)} is closed short on {pr.purchaseOrder?.poNumber}, and an urgent requisition (already approved) is created to buy it from another supplier.</Text>
              <Checkbox mt={2} size="sm" isChecked={d.confirm} onChange={(e) => set({ confirm: e.target.checked })}>The supplier accepted this amount</Checkbox>
              <SimpleGrid columns={{ base: 1, md: 2 }} spacing={3} mt={3}>
                <FormControl>
                  <FormLabel fontSize="sm">Recover inward freight (₹)</FormLabel>
                  <Input size="sm" type="number" min={0} step="0.01" value={d.freight} onChange={(e) => set({ freight: e.target.value })} />
                  <FormHelperText fontSize="xs">Share of {pr.purchaseOrder?.poNumber}'s freight paid on the rejected goods. 0 = not recovered.</FormHelperText>
                </FormControl>
                <FormControl>
                  <FormLabel fontSize="sm">Recover unloading / handling (₹)</FormLabel>
                  <Input size="sm" type="number" min={0} step="0.01" value={d.unloading} onChange={(e) => set({ unloading: e.target.value })} />
                  <FormHelperText fontSize="xs">Added to the debit note as its own line (GST % from settings, usually 0).</FormHelperText>
                </FormControl>
              </SimpleGrid>
            </Box>
          )}
          <SimpleGrid columns={{ base: 1, md: 2 }} spacing={3}>
            <FormControl><FormLabel fontSize="sm">Answered by</FormLabel><Input size="sm" maxLength={120} value={d.byName} onChange={(e) => set({ byName: e.target.value })} placeholder="Name at the supplier" /></FormControl>
            <FormControl><FormLabel fontSize="sm">Remarks</FormLabel><Input size="sm" maxLength={500} value={d.remarks} onChange={(e) => set({ remarks: e.target.value })} placeholder={d.type === "debit_note" && Number(d.freight || 0) !== Number(pr.proposedRecoveredCharges?.freight || 0) ? "Why the freight is not the PO's share (needed)" : "Optional"} /></FormControl>
          </SimpleGrid>
        </Stack>
      );
    }
    if (d.kind === "goods") {
      return (
        <SimpleGrid columns={{ base: 1, md: 2 }} spacing={3}>
          <FormControl><FormLabel fontSize="sm">Sent on</FormLabel><Input size="sm" type="date" max={todayIso()} value={d.dispatchDate || todayIso()} onChange={(e) => set({ dispatchDate: e.target.value })} /></FormControl>
          <FormControl><FormLabel fontSize="sm">Delivery challan no.</FormLabel><Input size="sm" value={d.challan || ""} onChange={(e) => set({ challan: e.target.value })} /></FormControl>
          <FormControl><FormLabel fontSize="sm">Vehicle no.</FormLabel><Input size="sm" value={d.vehicle || ""} onChange={(e) => set({ vehicle: e.target.value })} /></FormControl>
          <FormControl><FormLabel fontSize="sm">Transporter</FormLabel><Input size="sm" value={d.transporter || ""} onChange={(e) => set({ transporter: e.target.value })} /></FormControl>
          <FormControl><FormLabel fontSize="sm">LR no.</FormLabel><Input size="sm" value={d.lr || ""} onChange={(e) => set({ lr: e.target.value })} /></FormControl>
        </SimpleGrid>
      );
    }
    return null;
  };

  // ---------------------------------------------------------------- render
  if (!pr) {
    const notFound = prQuery.isError;
    return (
      <Center minH="240px" flexDirection="column" gap={3}>
        {notFound ? (
          <>
            <Text fontSize="sm" color="fg.muted">{humanizeServerMessage(getErrorMessage(prQuery.error, "Purchase Return not found."))}</Text>
            <Button size="sm" variant="secondary" onClick={() => navigate(BASE)}>Back to Purchase Returns</Button>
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
        breadcrumbs={[{ label: "Inventory" }, { label: "Purchase Return", to: BASE }]}
        steps={(
          <Box px={{ base: 2, md: "36px" }} pt="15px">
            <StepBar stepView={stepView} docType="purchaseReturn" currentStatus={status} steps={steps} doc={pr} />
          </Box>
        )}
        title={pr.returnNumber}
        subtitle={supplier.supplierName || undefined}
        indicator={<StatusIndicator docType="purchaseReturn" doc={pr} size="md" />}
        primaryAction={primaryAction}
        secondaryAction={secondaryAction}
        actionsMenu={actionsMenu}
        groups={groups}
        menu={menu}
        busy={!!busy}
        notice={notice}
        stepBar={<StepBar stepView={stepView} docType="purchaseReturn" currentStatus={status} steps={steps} doc={pr} />}
        tabs={tabs}
        meta={meta}
        sideBelow={connections}
        activity={(
          <>
            <DocTimeline docId={id} testId="pr-comments" commentsOnly />
            <ActivityFeed docType="pr" docId={id} queryKey={[...qk.inventory.purchaseReturn.detail(id), "activity"]} hideTypes={sidePanelShown ? HIDDEN_WITH_SIDE_PANEL : undefined} />
          </>
        )}
      />

      {/* Send / decision / goods dispatched: dialogs with their own fields */}
      <Modal isOpen={!!dialog} onClose={() => !busy && setDialog(null)} isCentered size="lg" scrollBehavior="inside">
        <ModalOverlay />
        <ModalContent>
          <ModalHeader fontSize="md">{dialog && DIALOG_TITLES[dialog.kind]}</ModalHeader>
          <ModalCloseButton isDisabled={!!busy} />
          <ModalBody>
            {dialog && dialogBody()}
            {dialog?.error && <Alert status="error" mt={3} fontSize="sm" borderRadius="md"><AlertIcon />{dialog.error}</Alert>}
          </ModalBody>
          <ModalFooter gap={2}>
            <Button size="sm" variant="ghost" onClick={() => setDialog(null)} isDisabled={!!busy}>Back</Button>
            <Button size="sm" colorScheme="blue" onClick={submitDialog} isLoading={busy === "dialog"}>
              {dialog && dialogButton[dialog.kind]}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* Cancel: what happens to the rejected goods, and why */}
      <RejectedReviewDialog
        pr={pr}
        isOpen={reviewOpen}
        canRetest={isDraft}
        isLoading={busy === "review"}
        onClose={() => setReviewOpen(false)}
        onConfirm={async (payload) => {
          setBusy("review");
          try {
            // The review the page showed: a second click or someone else's review in between is refused
            const res = await act(purchaseReturnService.review, pr._id, { ...payload, reviewSeq: (pr.reviewLog || []).length });
            setReviewOpen(false);
            showSuccess("Reviewed", res?.message);
          } finally {
            setBusy(null);
          }
        }}
      />
      <ReasonDialog
        isOpen={reasonDialog === "cancel"}
        title={`Cancel ${pr.returnNumber}?`}
        prompt="Only before it is sent: for example when the goods are kept or scrapped instead. The rejected quantity stays rejected on the GRN. This cannot be undone."
        placeholder="Reason (at least 5 characters)"
        confirmLabel="Cancel return"
        closeLabel="Keep"
        colorScheme="red"
        minLength={5}
        validate={() => (!disposition ? `Choose what happens to the goods (${offered("returnDispositions").map((o) => o.label.toLowerCase()).join(" or ")})` : "")}
        isLoading={busy === "reason"}
        onConfirm={cancelReturn}
        onClose={() => !busy && setReasonDialog(null)}
      >
        <FormControl isRequired mb={3}>
          <FormLabel fontSize="xs" mb={1}>What happens to the rejected goods?</FormLabel>
          <RadioGroup value={disposition} onChange={setDisposition}>
            <Stack spacing={1}>
              {/* The words, and which are offered, are Master › Reasons'. "Kept" overrides the QC rejection (goods enter usable stock): the server needs purchaseReturn_resolve */}
              {offered("returnDispositions").map((o) => (o.value === "kept" ? (
                <Radio key={o.value} size="sm" value="kept" isDisabled={!can.resolve || dispatched}>
                  {o.label}: we keep them (no return to the supplier){dispatched ? " — not possible, they were sent back" : !can.resolve ? " — needs the resolve right" : ""}
                </Radio>
              ) : (
                <Radio key={o.value} size="sm" value={o.value} isDisabled={!can.update}>
                  {o.label}: written off{!can.update ? " — needs the update right" : ""}
                </Radio>
              )))}
            </Stack>
          </RadioGroup>
        </FormControl>
      </ReasonDialog>

      {/* A late replacement settled by debit note instead */}
      <ReasonDialog
        isOpen={reasonDialog === "switch"}
        title={`Settle the rest of ${pr.returnNumber} by debit note?`}
        prompt={`${formatNumber(replacementMissing)} still to come of ${formatNumber(pr.replacement?.expectedQty || 0)}. A debit note is raised for what is missing, it is closed short on ${pr.purchaseOrder?.poNumber || "the PO"}, and an urgent requisition is created to buy it elsewhere.`}
        placeholder={left !== null && left < 0 ? "e.g. Replacement not received by the promised date" : "Reason (at least 5 characters)"}
        confirmLabel="Raise debit note"
        closeLabel="Back"
        colorScheme="red"
        minLength={5}
        isLoading={busy === "reason"}
        onConfirm={switchToDebitNote}
        onClose={() => !busy && setReasonDialog(null)}
      />

      {/* #47: the supplier disputes the rejection; the buyer upholds it or accepts (goods kept) */}
      <ReasonDialog
        isOpen={reasonDialog === "dispute"}
        title={`Resolve the dispute on ${pr.returnNumber}`}
        prompt={<Text fontSize="xs" mb={2}>{dispute?.byName || supplier.supplierName || "The supplier"} says: "{dispute?.reason}"</Text>}
        placeholder={disputeAction === "accept" ? "e.g. re-test passed, within spec" : "e.g. re-test confirms 280 GSM"}
        confirmLabel={disputeAction === "accept" ? "Accept and keep the goods" : "Uphold the rejection"}
        closeLabel="Back"
        colorScheme={disputeAction === "accept" ? "green" : "red"}
        minLength={5}
        validate={() => (!disputeAction ? "Choose whether to uphold the rejection or accept the dispute" : "")}
        isLoading={busy === "reason"}
        onConfirm={resolveDispute}
        onClose={() => !busy && setReasonDialog(null)}
      >
        <FormControl isRequired mb={3}>
          <FormLabel fontSize="xs" mb={1}>Our answer</FormLabel>
          <RadioGroup value={disputeAction} onChange={setDisputeAction}>
            <Stack spacing={1}>
              <Radio size="sm" value="uphold">Uphold the rejection: the supplier is asked again for a replacement or a debit note</Radio>
              <Radio size="sm" value="accept" isDisabled={dispatched}>Accept the dispute: the return is cancelled, the goods leave quarantine into stock and count as received on the PO{dispatched ? " — not possible, the goods were already sent back" : ""}</Radio>
            </Stack>
          </RadioGroup>
        </FormControl>
      </ReasonDialog>
    </>
  );
}

const HIDDEN_WITH_SIDE_PANEL = ["created", "edited"];
