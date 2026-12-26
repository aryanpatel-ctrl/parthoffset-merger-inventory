import { useCallback, useEffect, useMemo, useState } from "react";
import FlowConnections from "../../../shared/doc/FlowConnections";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Box, Button, Center, Flex, Link, Progress, Spinner, Text } from "@chakra-ui/react";
import { Link as RouterLink } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { qk, useFormDocQuery, useDocActions, useInvalidate, getErrorMessage } from "../../../api/query";
import { purchaseOrderService } from "../../../api/services/inventoryModule.service";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import {
  DocPage, StatusIndicator, FieldSection, FieldGrid, ItemsGrid, ActivityFeed, formatDate, formatNumber,
} from "../../../shared/doc";
import SupplierFormModal from "../../master/pages/Supplier/SupplierFormModal";
import { poLateNote, withJobCancelledNote, withLateNote, withOverdueNote } from "../utils/lateDelivery";
import { ReasonDialog, StepBar, POSummaryBox, PoSupplierPanel, SendPoDialog, ShortCloseDialog, DeliveryScheduleEditor } from "../components";
import PoItemsGrid from "../components/po/PoItemsGrid";
import usePoEditor from "../components/po/usePoEditor";
import { poFieldColumns } from "../components/po/poFields";
import { vendorStockLabel } from "../../../shared/vendorStock";
import { poPayload, poToForm, supplierDetailsOf, validatePo } from "../components/po/poForm";
import useStepView from "../hooks/useStepView";
import { poPageStepsOf, STEP_PARAM } from "../utils/stepView.js";
import { openQtyOf } from "../utils/poCalc";
import { supplierNameOf } from "../listConfigs";
import { docUrlOf, viewUrlOf, poLabelOf, isPoOpenForReceipt as openForReceipt, PO_RECEIVING_STATUSES as RECEIVING } from "../utils/docLifecycle";
import { poSourceOf } from "../utils/poSource";
import useInventoryEnums from "../hooks/useInventoryEnums";
import AttachmentsPanel from "../components/AttachmentsPanel";
import useGrnDraft from "../hooks/useGrnDraft";
import DocTimeline from "../../../shared/doc/DocTimeline";
import { dayNumber } from "../../../utils/companyTime";

const BASE = "/admin/inventory/purchase-order";
// ?edit=1: the page is in edit mode (the old /purchase-order/edit/:id redirects here with it)
const EDIT_PARAM = "edit";
const NO_ROWS = [];
// How the PO went out (side panel)
const SENT_TEXT = {
  email: "Emailed to the supplier",
  whatsapp: "Sent to the supplier on WhatsApp",
  both: "Sent to the supplier by email and WhatsApp",
  manual: "Marked as sent to the supplier",
};
// Whole calendar days (India time) a promised date is after the date asked for; 0 when on time or unknown
const istDay = (d) => dayNumber(d);
const daysLate = (promised, asked) => (promised && asked ? Math.max(0, istDay(promised) - istDay(asked)) : 0);
const nameOf = (u) => (u && typeof u === "object" ? u.name || u.userName || u.email : "") || "";
// Goods can be received (openForReceipt): the shared rule in utils/docLifecycle.js, also used by the PO list

/**
 * Notice line of a PO (UI standard §3.2): one sentence that says where the order stands and what is expected next.
 */
// Steps at which a PO can be put on hold (the server's rule, purchaseOrder.service HOLDABLE)
const HOLDABLE = ["draft", "pending_approval", "approved", "sent_to_vendor", "acknowledged", "supplier_rejected", "partially_received"];

/** What stops a draft from being sent: the PO form's required fields (validatePo) and a delivery date in the past */
const sendProblemsOf = (form, fromQuote) => {
  const errs = validatePo(form, { fromQuote });
  const list = [];
  if (errs.supplier) list.push("Supplier");
  if (errs.expectedDeliveryDate) list.push("Expected delivery");
  else if (String(form.expectedDeliveryDate).slice(0, 10) < new Date().toLocaleDateString("en-CA")) list.push("Expected delivery (it is in the past)");
  if (!form.modeOfTransport) list.push("Mode of transport");
  if (errs.items) list.push(`Items: ${errs.items.replace(/\.$/, "")}`);
  return list;
};

const poNotice = (po, { canSend, canApprove }) => {
  if (!po) return null;
  const s = po.poStatus;
  const by = (u) => (nameOf(u) ? ` by ${nameOf(u)}` : "");
  // On hold: nothing moves until it is resumed; the supplier that has it was told (and is reminded)
  if (po.hold?.active && !["cancelled", "received", "closed"].includes(s)) {
    const told = po.sentToVendorAt
      ? ` ${supplierNameOf(po) || "The supplier"} was told not to dispatch${po.hold.reminders ? `, reminded ${po.hold.reminders} time${po.hold.reminders === 1 ? "" : "s"} (last ${formatDate(po.hold.remindedAt)})` : ""}.`
      : "";
    return { color: "orange", text: `On hold since ${formatDate(po.hold.at)}${by(po.hold.by)}: ${po.hold.reason}.${told} Resume it to continue.` };
  }
  if (s === "cancelled") {
    return { color: "red", text: `Cancelled${by(po.cancelledBy)}${po.cancelledAt ? ` on ${formatDate(po.cancelledAt)}` : ""}${po.cancellationReason ? `: ${po.cancellationReason}` : ""}.` };
  }
  if (s === "supplier_rejected" || (s === "partially_received" && po.supplierResponse?.status === "declined")) {
    return { color: "red", text: `${supplierNameOf(po) || "The supplier"} cannot accept this order${po.supplierResponse?.reason ? `: "${po.supplierResponse.reason}"` : ""}. Click Edit to revise it or send it again unchanged, or cancel it on the PO list.` };
  }
  const revisionOpen = (po.revision || 0) > 0 && ["draft", "pending_approval", "approved"].includes(s);
  if (revisionOpen) {
    const stage = s === "pending_approval" ? "waiting for approval" : "not sent yet";
    const receiving = openForReceipt(po) ? " Receiving stays open during the revision: goods are checked against the lines shown here." : "";
    return { color: "orange", text: `Revision ${po.revision} (${stage})${po.revisionReason ? `: ${po.revisionReason}` : ""}. The supplier still has ${po.revision > 1 ? `revision ${po.revision - 1}` : "the original order"}.${receiving}` };
  }
  // A draft has no PO number: it gets one when it is sent (user decision 2026-10-23)
  if (s === "draft") return { color: "blue", text: canSend ? "Draft PO (no number yet). Click Edit to check it, then Send to supplier: it gets its PO number then." : "Draft PO, not sent to the supplier yet." };
  if (s === "pending_approval") {
    const why = po.approvalReason ? ` Needs approval: ${po.approvalReason}.` : "";
    return { color: "orange", text: canApprove ? `Waiting for your approval.${why}` : `Waiting for approval.${why}` };
  }
  if (s === "approved") return { color: "blue", text: canSend ? `${poLabelOf(po)} is approved, not sent yet. Click Edit, then Send to supplier.` : `${poLabelOf(po)} is approved, not sent to the supplier yet.` };
  // Sent = accepted: the price and terms were agreed in the quotation (no confirmation step)
  if (s === "sent_to_vendor") return { color: "blue", text: `Sent to ${supplierNameOf(po) || "the supplier"}${po.sentToVendorAt ? ` on ${formatDate(po.sentToVendorAt)}` : ""}. Goods can be received against it.` };
  if (s === "acknowledged") {
    const who = supplierNameOf(po) || "the supplier";
    // Confirmed by phone and entered by the buyer (supplierResponse.via "buyer"), not on the supplier's own link
    const by = po.supplierResponse?.via === "buyer" ? " (recorded by buyer)" : "";
    // A promise later than the date asked for is worth a look (the MR may need the goods sooner)
    const late = daysLate(po.confirmedDeliveryDate, po.expectedDeliveryDate);
    if (late > 0) {
      return { color: "orange", text: `Confirmed by ${who}${by}, but for ${formatDate(po.confirmedDeliveryDate)}: ${late} day${late === 1 ? "" : "s"} later than the ${formatDate(po.expectedDeliveryDate)} asked for.` };
    }
    return { color: "green", text: `Confirmed by ${who}${by}${po.confirmedDeliveryDate ? `, delivery promised for ${formatDate(po.confirmedDeliveryDate)}` : ""}.` };
  }
  if (s === "partially_received" && po.supplierResponse?.status === "pending" && (po.revision || 0) > 0) {
    return { color: "blue", text: `Revision ${po.revision} sent to ${supplierNameOf(po) || "the supplier"}${po.sentToVendorAt ? ` on ${formatDate(po.sentToVendorAt)}` : ""}. Goods received so far stay received.` };
  }
  if (s === "partially_received") {
    const open = (po.items || []).reduce((t, l) => t + openQtyOf(l), 0);
    return { color: "orange", text: `Partly received: ${formatNumber(open)} still to come. Receive the rest, or close it short if the supplier will not deliver.` };
  }
  // Received: nothing waits, the Completed status and each line's Received say it (ERP deep dive 2026-12-22 §10.3);
  // "everything was received" was also wrong when a line was closed short
  if (s === "received") return null;
  if (s === "closed") return { color: "gray", text: "Closed: what came was received and the rest will not come. Re-open it if the rest is expected after all." };
  return null;
};


/**
 * Purchase Order document page: /admin/inventory/purchase-order/:id (user decisions 2026-10-23).
 * Two steps: Draft PO (no number; checked and changed here) → Sent to supplier (it gets its PO number when sent).
 * No confirmation step: the supplier, rates and terms were agreed in the RFQ quotation. Approval only when an Approval
 * Rule asks it (owner 2026-11-17, e.g. a PO of ₹1,00,000 or more): Send makes it wait for approval on the Draft PO
 * step (Approve / Reject there, for the right's holders); approved, Send sends it. Like the
 * MR / Review / RFQ pages: view mode first with only Edit (greyed out with the reason when nothing can be done; only
 * Resume while on hold), edit mode with Cancel and the step's buttons, no tabs or menus, Connections in the side
 * panel. Cancel PO and Amend are on the PO list. Receiving (GRN, close short) is unchanged.
 *
 * preview (Create PO on the RFQ list, user decision 2026-10-25; /purchase-order/new-from-mr?mr=&itemType=): the draft
 * the server would make, shown read-only and NOT saved, with Cancel and Confirm. Only Confirm creates the draft (the
 * server refuses it when the draft would now be different, and the preview is loaded again).
 */
export default function PurchaseOrderDoc({ preview = false } = {}) {
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { hasPermission } = usePermission();
  const { showSuccess, showError, showWarning } = useCustomToast();
  // Option labels (payment terms, transport, line statuses) come from the server, never typed here
  const { labelOf, options } = useInventoryEnums();

  const can = {
    update: hasPermission("purchaseOrder_update"),
    approve: hasPermission("purchaseOrder_approve"),
    send: hasPermission("purchaseOrder_send"),
    delete: hasPermission("purchaseOrder_delete"),
    grn: hasPermission("grn_create"),
  };

  // ---------------------------------------------------------------- data
  const docQuery = useFormDocQuery({
    entity: qk.inventory.po, id, fetchFn: purchaseOrderService.getById, onError: () => {},
    // The PO's email / WhatsApp go out in the background after Send: refreshed every 2 s until neither is "sending"
    refreshWhile: (doc) => (doc.emailStatus === "sending" || doc.waStatus === "sending" ? 2000 : false),
  });
  // Preview: the draft as it would be made now (never cached, so it always shows the current figures)
  const previewMr = preview ? searchParams.get("mr") || "" : "";
  const previewType = preview ? searchParams.get("itemType") || "" : "";
  const previewQuery = useQuery({
    queryKey: ["po-from-mr-preview", previewMr, previewType],
    queryFn: async () => (await purchaseOrderService.previewFromMr({ materialRequisition: previewMr, itemType: previewType || undefined }))?.data,
    enabled: preview && !!previewMr,
    gcTime: 0,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const po = (preview ? previewQuery.data?.po : docQuery.data) || null;
  // The fingerprint of the draft on screen: Confirm sends it. None while the preview loads or after it failed (a
  // failed reload keeps the earlier draft on screen, but that draft can no longer be confirmed)
  const shownFingerprint = preview && !previewQuery.isFetching && !previewQuery.isError ? previewQuery.data?.fingerprint || null : null;
  const status = po?.poStatus || "draft";
  const revisionOpen = (po?.revision || 0) > 0 && ["draft", "pending_approval", "approved"].includes(status);
  const onHold = !!po?.hold?.active;

  // Draft PO → Sent to supplier
  const pageSteps = poPageStepsOf(po);
  const wantsEdit = searchParams.get(EDIT_PARAM) === "1";
  const viewingPast = searchParams.has(STEP_PARAM);
  const setEditParam = useCallback((on) => setSearchParams((prev) => {
    const next = new URLSearchParams(prev);
    if (on) next.set(EDIT_PARAM, "1"); else next.delete(EDIT_PARAM);
    return next;
  }, { replace: true }), [setSearchParams]);

  // What can be done on each step (the server checks every rule again)
  const SENT = ["sent_to_vendor", "acknowledged", "supplier_rejected", "partially_received"];
  const canHold = !!po && HOLDABLE.includes(status) && can.update;
  const canRevise = SENT.includes(status) && can.send;
  const canShortClose = status === "partially_received" && can.update && (po?.items || []).some((l) => openQtyOf(l) > 0);
  // ERPNext's Close: a PO with the supplier stops expecting the rest (all lines at once); Re-open undoes it
  const canClose = SENT.includes(status) && can.update && (po?.items || []).some((l) => openQtyOf(l) > 0);
  const canReceive = openForReceipt(po) && can.grn;
  // New GRN: the draft is made at once and opens (owner 2026-11-16)
  const grnDraft = useGrnDraft();
  const stepCanAct = !po || onHold ? {} : {
    1: (status === "draft" && (can.update || can.send || canHold)) || (status === "pending_approval" && can.approve) || (status === "approved" && (can.send || canHold)),
    2: canRevise || canShortClose || canClose || (SENT.includes(status) && canHold),
  };
  const fieldsEditable = status === "draft" && can.update;

  // The step shown: the one clicked (?step=), else the current one
  const stepView = useStepView({
    currentStep: pageSteps.currentStep,
    maxStep: pageSteps.maxStep,
    reachedStep: pageSteps.reachedStep,
    isCancelled: status === "cancelled",
    isCreate: false,
    loaded: !!po,
    isDirty: false,
  });
  const bodyStep = stepView.viewStep || Math.max(1, Math.min(pageSteps.currentStep || pageSteps.reachedStep || 1, 2));
  const canActHere = !!stepCanAct[bodyStep];
  // Edit mode (?edit=1, also from the PO list's pencil): only on a step with something to do, never on a step viewed back
  const editing = !preview && !!po && wantsEdit && canActHere && !viewingPast;
  const fieldEditing = editing && bodyStep === 1 && fieldsEditable;
  // ?edit=1 where nothing can be done: the plain page
  useEffect(() => {
    if (po && wantsEdit && (preview || !(canActHere && !viewingPast))) setEditParam(false);
  }, [po, wantsEdit, canActHere, viewingPast, setEditParam, preview]);

  const editor = usePoEditor({ po, editing: fieldEditing });
  const form = fieldEditing ? editor.form : null;
  const dirty = fieldEditing && editor.dirty;

  // Send to supplier only with every required field filled (user request 2026-10-23); the server checks the same.
  // Checked when Send to supplier is clicked (nothing is marked before that); then the notice keeps the list current
  const fromQuote = editor.flags.fromQuote;
  const [sendTried, setSendTried] = useState(false);
  useEffect(() => { if (!fieldEditing) setSendTried(false); }, [fieldEditing]);
  const sendProblems = useMemo(() => (form ? sendProblemsOf(form, fromQuote) : []), [form, fromQuote]);
  // The save checks plus what only sending needs (Mode of transport), marked on the fields
  const { validate, setErrors } = editor;
  const validateForSend = useCallback(() => {
    const errs = { ...validate(), ...(!form?.modeOfTransport ? { modeOfTransport: "Mode of transport is required to send" } : {}) };
    setErrors(errs);
    return errs;
  }, [validate, setErrors, form]);
  useEffect(() => {
    if (sendTried && form) validateForSend();
  }, [sendTried, form, validateForSend]);

  // ---------------------------------------------------------------- actions
  const act = useDocActions(qk.inventory.po, id, "po");
  const [busyKey, setBusyKey] = useState(null);
  const [dialog, setDialog] = useState(null); // "reject" | "revise" | "closePo" | "hold" | "remind" | "delete"
  const [sendOpen, setSendOpen] = useState(false);
  const [shortCloseOpen, setShortCloseOpen] = useState(false);
  const [scheduleFor, setScheduleFor] = useState(null);
  const [supplierModalOpen, setSupplierModalOpen] = useState(false);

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
  const close = () => { setDialog(null); setEditParam(false); };
  // A send refused because the PO was sent elsewhere reloads it (useDocMutation): the send dialog no longer applies
  useEffect(() => {
    if (sendOpen && !["draft", "approved"].includes(status)) setSendOpen(false);
  }, [sendOpen, status]);

  // A PO an Approval Rule stopped is decided here (owner 2026-11-17), by the holders of its step's right
  const approve = () => run("approve", () => act(purchaseOrderService.approve, id), { success: ["Approved", `${poLabelOf(po)} is approved: send it to the supplier`], done: () => setEditParam(false) }).catch(toastError("Could not approve"));
  const reject = (reason) => run("reject", () => act(purchaseOrderService.reject, id, { reason }), { success: ["Rejected", `${poLabelOf(po)} goes back to draft`], done: close });
  // A revision opens straight in edit mode on the Draft PO step
  const revise = (reason) => run("revise", () => act(purchaseOrderService.revise, id, { reason }), {
    success: ["Revision opened", "Change the order, then send it again"],
    done: () => { setDialog(null); setSearchParams((prev) => { const next = new URLSearchParams(prev); next.delete(STEP_PARAM); next.set(EDIT_PARAM, "1"); return next; }, { replace: true }); },
  });
  // ERPNext's Status › Close and Re-open (report 2026-12-01): a closed PO expects nothing more until it is re-opened
  const closePo = (reason) => run("closePo", () => act(purchaseOrderService.close, id, { reason }), { success: (r) => ["Closed", r?.message || `${poLabelOf(po)} is closed: the rest will not come`], done: close });
  const reopen = () => run("reopen", () => act(purchaseOrderService.reopen, id, {}), { success: (r) => ["Re-opened", r?.message || `${poLabelOf(po)} is re-opened: what is still due is expected again`] }).catch(toastError("Could not re-open"));
  const hold = (reason) => run("hold", () => act(purchaseOrderService.hold, id, { reason }), { success: (r) => ["On hold", r?.message || `${poLabelOf(po)} is on hold`], done: close });
  // Overdue: remind the supplier the way the PO reached it (user decision 2026-10-24)
  const remind = (note) => run("remind", () => act(purchaseOrderService.remindDelivery, id, { note }), { success: (r) => ["Reminder", r?.message || "Supplier reminded"], done: close });
  const resume = () => run("resume", () => act(purchaseOrderService.resume, id, {}), { success: (r) => ["Resumed", r?.message || `${poLabelOf(po)} is resumed`] }).catch(toastError("Could not resume"));
  const discardRevision = () => run("discard", () => act(purchaseOrderService.discardRevision, id), { success: (r) => ["Revision discarded", r?.message || "Back to the version the supplier has"], done: () => setEditParam(false) }).catch(toastError("Could not discard"));
  const remove = () => run("delete", () => act(purchaseOrderService.delete, id), { success: ["Deleted", "The draft PO was deleted; its quantities can be ordered again"], done: () => { setDialog(null); navigate(BASE); } });
  // Send to supplier: a draft gets its PO number and goes out in one go (the server submits it first)
  const send = (sendVia, { cc = [] } = {}) => run("send", () => act(purchaseOrderService.sendToVendor, id, { sendVia, cc }), {
    done: (r) => {
      const number = r?.data?.poNumber || r?.data?.po?.poNumber;
      // An Approval Rule stopped it: it waits for its approval (not sent)
      if (r?.data?.poStatus === "pending_approval") showSuccess("Sent for approval", r.message || "It goes to the supplier once approved");
      else if (r?.data?.emailResult && !r.data.emailResult.success) showWarning("Sent, email failed", r.message);
      else showSuccess("PO sent", number ? `${number} sent to the supplier` : r?.message || "PO sent to the supplier");
      setSendOpen(false);
      setSearchParams((prev) => { const next = new URLSearchParams(prev); next.delete(EDIT_PARAM); next.delete(STEP_PARAM); return next; }, { replace: true });
    },
  }).catch(toastError("Could not send"));
  // Preview: Confirm creates the draft (with the preview's fingerprint) and opens it; Cancel leaves, nothing created
  const invalidate = useInvalidate();
  const confirmDraft = async () => {
    if (!shownFingerprint) return;
    setBusyKey("confirm");
    try {
      const res = await purchaseOrderService.createFromMr({ materialRequisition: previewMr, itemType: previewType || undefined, expected: shownFingerprint });
      const made = res?.data?.data || res?.data;
      showSuccess("Draft PO created", "Check it, then Send to supplier: it gets its PO number then.");
      invalidate("po");
      invalidate("rfq");
      invalidate("mr");
      if (made?._id) navigate(docUrlOf("po", made._id), { replace: true });
    } catch (error) {
      const changed = (error?.response?.status || error?.status || error?.statusCode) === 409;
      if (changed) {
        showWarning("The draft changed", getErrorMessage(error, "It changed since you opened it: look at it again, then confirm."));
        previewQuery.refetch();
      } else {
        showError("Draft PO not created", getErrorMessage(error, "Could not create the draft PO"));
      }
    } finally {
      setBusyKey(null);
    }
  };
  const leavePreview = () => {
    if ((window.history.state?.idx || 0) > 0) navigate(-1);
    else navigate("/admin/inventory/vendor-rfq?view=waiting");
  };
  const shortClose = (payload) => run("shortClose", () => act(purchaseOrderService.shortClose, id, payload), { success: (r) => ["Closed short", r?.message || "The open quantity is no longer expected"], done: () => { setShortCloseOpen(false); setEditParam(false); } });

  // ---------------------------------------------------------------- editing
  const startEdit = () => setSearchParams((prev) => { const next = new URLSearchParams(prev); next.delete(STEP_PARAM); next.set(EDIT_PARAM, "1"); return next; }, { replace: true });
  // Cancel: the changes are dropped and the page shows the saved PO again
  const cancelEdit = () => {
    editor.discard();
    setEditParam(false);
  };
  const scrollToFirstError = (errs) => {
    const first = Object.keys(errs).find((k) => errs[k]);
    if (!first) return false;
    const el = first === "items" || first === "rows" ? document.getElementById("po-items") : document.querySelector(`[data-field="${first}"]`);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
    return true;
  };
  // Save keeps the page in edit mode, so the draft can be sent next; true when saved
  const handleSave = async ({ quiet = false } = {}) => {
    if (scrollToFirstError(editor.validate())) return false;
    setBusyKey("save");
    try {
      // The version the edit started from goes with it (form.__v): a change by someone else is refused, not overwritten
      const response = await act(purchaseOrderService.update, id, poPayload(editor.form));
      editor.resetFrom(response?.data);
      if (!quiet) showSuccess("Saved", "The draft PO is saved. Send it to the supplier when it is ready.");
      return true;
    } catch (error) {
      showError("Could not save", getErrorMessage(error, "Failed to save"));
      return false;
    } finally {
      setBusyKey(null);
    }
  };
  // Send to supplier: the required fields are checked now; what is missing is marked and listed. Unsaved changes are
  // saved first, then the send dialog opens
  const trySend = async () => {
    // The fields are not being edited (the right to send without the right to change POs): the saved PO is checked,
    // as the server's send-to-vendor (purchaseOrder_send only) does
    if (!fieldEditing) {
      const problems = sendProblemsOf(poToForm(po), fromQuote);
      if (problems.length) {
        showError("Complete the PO first", `${problems.join(" · ")}. Someone who can change purchase orders must fill it in.`);
        return;
      }
      setSendOpen(true);
      return;
    }
    setSendTried(true);
    const errs = validateForSend();
    const problems = sendProblemsOf(editor.form || {}, fromQuote);
    if (problems.length) {
      scrollToFirstError(errs);
      showError("Complete the PO first", problems.join(" · "));
      return;
    }
    if (dirty && !(await handleSave({ quiet: true }))) return;
    setSendOpen(true);
  };

  // ---------------------------------------------------------------- head: view mode only Edit; edit mode Cancel + the step's buttons
  let primaryAction = null;
  const extraActions = [];
  const whyNoEdit = !po ? "" : status === "cancelled" ? "This PO was cancelled (Amend is on the PO list)"
    : ["received", "closed"].includes(status) ? "Everything on this order is done: nothing to change"
      : bodyStep === 1 && !["draft", "pending_approval"].includes(status) ? "Already sent: change it with Revise on Sent to supplier"
        : !can.update && !can.send && !can.approve ? "You cannot change purchase orders"
          : "Nothing to do on this step";
  let secondaryAction = null;
  if (preview) {
    if (po) {
      extraActions.push({ label: "Cancel", onClick: leavePreview, isDisabled: busyKey === "confirm" });
      primaryAction = {
        label: "Confirm", onClick: confirmDraft, isLoading: busyKey === "confirm", isDisabled: !shownFingerprint, shortcut: "mod+s",
        ...(previewQuery.isError && !previewQuery.isFetching ? { tooltip: `The draft could not be prepared again: ${getErrorMessage(previewQuery.error, "go back to the RFQ list")}` } : {}),
      };
    }
  } else if (po && onHold && !["cancelled", "received", "closed"].includes(status)) {
    // On hold: Resume; Edit stays visible, greyed out (it never vanishes; user rule 2026-10-23)
    secondaryAction = { label: "Edit", onClick: () => {}, isDisabled: true, tooltip: "On hold: resume it to change or send it" };
    if (can.update || can.approve) primaryAction = { label: "Resume", onClick: resume, isLoading: busyKey === "resume", shortcut: "mod+s" };
  } else if (po && !editing) {
    primaryAction = canActHere
      ? { label: "Edit", onClick: startEdit, shortcut: "mod+e" }
      // A closed PO: its one step is Re-open (ERPNext: Status › Re-open)
      : status === "closed" && can.update ? { label: "Re-open", onClick: reopen, isLoading: busyKey === "reopen", shortcut: "mod+s" }
      : { label: "Edit", onClick: () => {}, isDisabled: true, tooltip: whyNoEdit };
    // Receive against this PO (owner 2026-11-16: no connections box; ERPNext's Create › Purchase Receipt in the head)
    if (canReceive) extraActions.push({ label: "New GRN", onClick: () => grnDraft.start(id), isLoading: grnDraft.busyPo === id });
  } else if (po) {
    extraActions.push({ label: "Cancel", onClick: cancelEdit });
    const holdButton = canHold ? { label: "Hold…", onClick: () => setDialog("hold"), isDisabled: dirty } : null;
    if (bodyStep === 1 && status === "draft") {
      if (holdButton) extraActions.push(holdButton);
      if (can.update) extraActions.push({ label: "Save", onClick: () => handleSave(), isLoading: busyKey === "save", isDisabled: !dirty, tooltip: "Nothing changed" });
      if (can.send) primaryAction = { label: "Send to supplier…", onClick: trySend, isLoading: busyKey === "save", shortcut: "mod+s" };
    } else if (bodyStep === 1 && status === "pending_approval") {
      if (holdButton) extraActions.push(holdButton);
      if (can.approve) {
        extraActions.push({ label: "Reject…", onClick: () => setDialog("reject") });
        primaryAction = { label: "Approve", onClick: approve, isLoading: busyKey === "approve", shortcut: "mod+s" };
      }
    } else if (bodyStep === 1 && status === "approved") {
      if (holdButton) extraActions.push(holdButton);
      if (can.send) primaryAction = { label: "Send to supplier…", onClick: () => setSendOpen(true), shortcut: "mod+s" };
    } else if (bodyStep === 2) {
      if (holdButton) extraActions.push(holdButton);
      if (canRevise) extraActions.push({ label: "Revise…", onClick: () => setDialog("revise") });
      if (canShortClose) extraActions.push({ label: "Close short…", onClick: () => setShortCloseOpen(true) });
      if (canClose) extraActions.push({ label: "Close…", onClick: () => setDialog("closePo"), isDisabled: dirty });
      if (po.overdue && can.send && !onHold) extraActions.push({ label: "Remind supplier…", onClick: () => setDialog("remind"), isDisabled: dirty });
    }
  }

  // Delivering after the MR's "Required by" is worth a look (the job may wait for it)
  // Editing the draft: what to do now (the view-mode notice says "Click Edit")
  const supplierWhy = previewQuery.data?.supplierReason ? ` Supplier: ${previewQuery.data.supplierName || supplierNameOf(po)}, ${previewQuery.data.supplierReason}.` : "";
  const notice = preview ? { color: "orange", text: `Not saved yet: nothing is created until you click Confirm.${supplierWhy} After Confirm it is a draft PO you can still change before Send to supplier.` }
    : stepView.viewStep ? null
    : fieldEditing && sendTried && sendProblems.length ? { color: "orange", text: `To send this PO, complete: ${sendProblems.join(" · ")}. Then click Send to supplier again.` }
      : fieldEditing ? { color: "blue", text: can.send ? "Check the PO. Save your changes, then Send to supplier: it gets its PO number then." : "Check the PO and save your changes." }
      : withJobCancelledNote(withOverdueNote(withLateNote(poNotice(po, { canSend: can.send, canApprove: can.approve }), poLateNote(po)), po), po);

  // ---------------------------------------------------------------- fields
  const fields = po ? poFieldColumns({ po, editor: fieldEditing ? editor : null, labelOf, options, onAddSupplier: () => setSupplierModalOpen(true) }) : null;
  const fieldMode = fieldEditing && form ? "edit" : "read";
  const totals = fieldEditing && editor.totals ? editor.totals : po ? {
    // The saved PO: exactly what was stored
    subtotal: po.subtotal || 0,
    discountAmount: po.discountAmount || 0,
    taxableAmount: po.taxableAmount || 0,
    cgstAmount: po.cgstAmount || 0,
    sgstAmount: po.sgstAmount || 0,
    igstAmount: po.igstAmount || 0,
    totalGstAmount: po.totalGstAmount || 0,
    chargesAmount: po.chargesAmount ?? ((po.freightCharges || 0) + (po.packingCharges || 0) + (po.otherCharges || 0)),
    totalAmount: po.totalAmount || 0,
    isInterState: !!po.isInterState,
  } : null;
  const items = fieldEditing && form ? form.items || [] : po?.items || [];
  const flags = editor.flags;
  // What a line may still change while editing
  const editHint = !fieldEditing ? "" : flags.fromQuote
    ? `From ${poSourceOf(po).rfq?.number || "the RFQ"}${po?.sourceQuote?.quoteNumber ? ` · quotation ${po.sourceQuote.quoteNumber}` : ""}: ${flags.revisionOpen ? "this revision may change rate and GST; quantity up to the quotation." : "item, rate and GST come from the quotation; the quantity can only be lowered."}`
    : flags.mrLinked
      ? "Ordered for the MR: items and units stay as the MR asked; set quantity, rate and GST."
      : "";

  const itemsSection = po && (
    <FieldSection label={`Items (${items.length})`} id="po-items">
      {editHint && <Text fontSize="sm" color="fg.muted" mb={2} data-testid="po-edit-hint">{editHint}</Text>}
      {/* ERPNext's % Received (per_received), kept by the server as its GRNs post */}
      {/* Shown while goods are still due: once received or closed, each line's Received says it */}
      {po.perReceived !== undefined && po.perReceived !== null && !["draft", "pending_approval", "cancelled", "received", "closed"].includes(po.poStatus) && (
        <Box mb={2} maxW="320px" data-testid="po-per-received">
          <Text fontSize="sm" color="fg.muted">{`% Received: ${formatNumber(Math.round(Number(po.perReceived) * 100) / 100)}%`}</Text>
          <Progress value={Math.min(100, Number(po.perReceived) || 0)} size="xs" colorScheme={Number(po.perReceived) >= 100 ? "green" : "orange"} borderRadius="sm" />
        </Box>
      )}
      <PoItemsGrid
        mode={fieldMode}
        items={items}
        amounts={fieldEditing ? editor.totals?.items || [] : []}
        editor={fieldEditing ? editor : null}
        onSchedule={setScheduleFor}
        errorLine={fieldEditing ? editor.errors.items || "" : ""}
      />
    </FieldSection>
  );
  const summaryBox = totals && (
    <POSummaryBox
      subtotal={totals.subtotal}
      discountAmount={totals.discountAmount}
      taxableAmount={totals.taxableAmount}
      cgstAmount={totals.cgstAmount}
      sgstAmount={totals.sgstAmount}
      igstAmount={totals.igstAmount}
      totalGstAmount={totals.totalGstAmount}
      otherCharges={totals.chargesAmount || 0}
      grandTotal={totals.totalAmount}
      isInterState={totals.isInterState}
    />
  );

  // ---------------------------------------------------------------- connected documents
  // No right panel, no connections boxes and no MR / RFQ / review links in the head (owner 2026-11-16, as Review, Vendor
  // RFQ and Quotation Review): the GRNs received against it are a table on Sent to supplier
  const grns = (po?.grns || []).map((g) => (typeof g === "object" ? g : { _id: g }));
  const grnTable = grns.length > 0 && (
    <FieldSection label={`Goods received (${grns.length})`} id="po-grns">
      <ItemsGrid label="Goods receipts of this PO" mode="read" rows={grns} rowKey={(g, i) => g._id || i} columns={[
        { key: "grn", label: "GRN", render: (g) => <Link as={RouterLink} to={viewUrlOf("grn", g._id)} textDecoration="underline">{g.grnNumber || "Draft GRN"}</Link> },
        { key: "status", label: "Status", render: (g) => <StatusIndicator docType="grn" doc={g} /> },
      ]} />
    </FieldSection>
  );


  // ---------------------------------------------------------------- step bodies (each shows only its own data)
  const stepBody = po && ({
    // 1 Draft PO: what Send for PO (or Create PO) made, checked and changed here
    1: (
      <>
        <FieldSection>
          {/* No Delivery address (owner 2026-11-16; the server keeps none: what was typed was lost on Save) */}
          <FieldGrid mode={fieldMode} columns={fields.header} errors={editor.errors} onChange={editor.change} emptyText="—" />
        </FieldSection>
        {itemsSection}
        <FieldSection label="Charges and totals">
          <Flex justify="space-between" align="flex-start" gap={6} wrap="wrap">
            <Box flex="1" minW="260px" maxW="560px">
              <FieldGrid mode={fieldMode} columns={fields.charges} errors={editor.errors} onChange={editor.change} emptyText="—" />
              <Text fontSize="xs" color="fg.subtle" mt={2}>Final amounts, added after GST.</Text>
            </Box>
            {summaryBox}
          </Flex>
        </FieldSection>
        {/* No Terms and notes section (owner 2026-11-16) */}
      </>
    ),
    // 2 Sent to supplier: how and when it went out, the supplier's tools (with Edit), and what was ordered
    2: (
      <>
        <FieldSection label="Sent to supplier" id="po-sent">
          {status === "approved" && !po.sentToVendorAt ? (
            <Text fontSize="sm" color="fg.muted">{po.poNumber} is not sent yet. Click Edit, then Send to supplier.</Text>
          ) : (
            <PoSupplierPanel po={po} onChanged={() => docQuery.query?.refetch?.()} showEdit={false} readOnly={!editing} workflowButtons={false} brief={["received", "closed"].includes(status)} />
          )}
          {/* Delivered straight to a tooling vendor, not our store */}
          {po.deliverToVendor && (
            <Text fontSize="sm" color="fg.default" mt={3} data-testid="po-delivered-to">Deliver to: {po.deliverToVendor.supplierName} ({vendorStockLabel(po.deliverToKind)})</Text>
          )}
        </FieldSection>
        {itemsSection}
        <FieldSection label="Total">
          <Flex justify="flex-end">{summaryBox}</Flex>
        </FieldSection>
        {grnTable}
      </>
    ),
  }[bodyStep]);

  // Edit mode, Draft PO step: delete a draft never sent, or drop a revision (red links at the bottom)
  const bottomLinks = editing && bodyStep === 1 && status === "draft" && (
    <Flex gap={6} px={4} pb={4}>
      {!revisionOpen && can.delete && (
        <Link as="button" type="button" fontSize="sm" color="indicator.red.fg" textDecoration="underline" onClick={() => setDialog("delete")}>Delete this draft</Link>
      )}
      {revisionOpen && can.update && (
        <Link as="button" type="button" fontSize="sm" color="indicator.red.fg" textDecoration="underline" onClick={discardRevision}>Discard this revision</Link>
      )}
    </Flex>
  );

  const scheduleLine = scheduleFor !== null ? items[scheduleFor] : null;
  const dialogProps = useMemo(() => ({
    reject: { title: `Reject ${poLabelOf(po)}?`, prompt: "The PO goes back to draft so it can be corrected.", placeholder: "Why is it rejected? (at least 10 characters)", confirmLabel: "Reject", colorScheme: "red", minLength: 10, onConfirm: reject },
    revise: { title: `Revise ${poLabelOf(po)}`, prompt: `A new version opens on the Draft PO step (rate, quantity, date, terms). The supplier keeps the current version until the revision is sent.${RECEIVING.includes(status) ? " Goods can still be received meanwhile." : ""}${status === "partially_received" ? " Goods already received stay received: a line cannot go below that quantity." : ""}`, placeholder: "What changes and why (at least 10 characters)", confirmLabel: "Open revision", colorScheme: "orange", minLength: 10, onConfirm: revise },
    remind: { title: `Remind ${supplierNameOf(po) || "the supplier"} about ${poLabelOf(po)}?`, prompt: `${po?.overdue ? `It was due ${formatDate(po.overdue.dueDate)} (${po.overdue.daysLate} day${po.overdue.daysLate === 1 ? "" : "s"} late). ` : ""}${po?.sentVia === "manual" || !po?.sentVia ? "This PO was handed over by hand: phone the supplier; the reminder is noted in the PO history." : `The reminder goes the way the PO was sent (${po.sentVia === "both" ? "email and WhatsApp" : po.sentVia}), with what is still due.`}`, placeholder: "Note to the supplier (optional), e.g. please send by Friday", confirmLabel: "Send reminder", colorScheme: "blue", minLength: 0, onConfirm: remind },
    hold: { title: `Put ${poLabelOf(po)} on hold?`, prompt: `Nothing moves until it is resumed: no sending or receiving.${po?.sentToVendorAt ? ` ${supplierNameOf(po) || "The supplier"} is told not to dispatch (the way the PO was sent) and reminded every few days; the reason below is not sent.` : ""}`, placeholder: "Why? e.g. client payment pending (at least 5 characters)", confirmLabel: "Put on hold", colorScheme: "purple", minLength: 5, onConfirm: hold },
    closePo: { title: `Close ${poLabelOf(po)}?`, prompt: "What is still due will not come: it is no longer on order, and nothing more can be received on this PO. Goods already received stay received. Re-open it later if the rest is expected after all.", placeholder: "Why? e.g. supplier stopped this paper (at least 5 characters)", confirmLabel: "Close PO", colorScheme: "red", minLength: 5, onConfirm: closePo },
    delete: { title: "Delete this draft PO?", prompt: "The draft is removed for good; it never had a PO number. Its quantities can be ordered again (the RFQ's award is open again).", placeholder: "Note (optional)", confirmLabel: "Delete", closeLabel: "Keep", colorScheme: "red", minLength: 0, onConfirm: remove },
  }), [po?.poNumber, po?.supplierSnapshot?.name, po?.supplierName, status]); // eslint-disable-line react-hooks/exhaustive-deps
  const current = dialog ? dialogProps[dialog] : null;

  // ---------------------------------------------------------------- render
  if (!po) {
    const notFound = preview ? previewQuery.isError || !previewMr : docQuery.query?.isError;
    return (
      <Center minH="240px" flexDirection="column" gap={3}>
        {notFound && preview ? (
          <>
            <Text fontSize="sm" color="fg.muted">{previewMr ? getErrorMessage(previewQuery.error, "The draft PO could not be prepared.") : "Open Create PO from the RFQ list."}</Text>
            <Button size="sm" variant="secondary" onClick={leavePreview}>Back to the RFQ list</Button>
          </>
        ) : notFound ? (
          <>
            <Text fontSize="sm" color="fg.muted">{getErrorMessage(docQuery.query.error, "Purchase Order not found.")}</Text>
            <Button size="sm" variant="secondary" onClick={() => navigate(BASE)}>Back to Purchase Orders</Button>
          </>
        ) : <Spinner size="md" color="fg.subtle" />}
      </Center>
    );
  }

  return (
    <>
      <DocPage
        // ERPNext's desk look, as Review, Vendor RFQ and Quotation Review (owner 2026-11-16): the numbered steps on top,
        // no right sidebar, no connections boxes; Comments above its own Activity
        look="erp"
        breadcrumbs={[{ label: "Inventory" }, { label: "Purchase Order", to: BASE }]}
        steps={(
          <Box px={{ base: 2, md: "36px" }} pt="15px">
            <StepBar stepView={stepView} docType="po" currentStatus={status} steps={pageSteps.steps} doc={po} showViewingLine={false} />
          </Box>
        )}
        // The right panel as every other page (owner 2026-12-22, in place of 2026-11-16's none): what it was made from and
        // what was made from it, then its attachments
        title={preview ? "New draft PO" : poLabelOf(po)}
        subtitle={supplierNameOf(po)}
        indicator={<StatusIndicator docType="po" doc={po} dirty={dirty} isNew={preview} size="md" />}
        primaryAction={primaryAction}
        secondaryAction={secondaryAction}
        extraActions={extraActions}
        busy={!!busyKey}
        notice={notice}
        stepBar={<StepBar stepView={stepView} docType="po" currentStatus={status} steps={pageSteps.steps} doc={po} showViewingLine={false} />}
        sideBelow={preview ? null : <><FlowConnections id={id} /><AttachmentsPanel docType="po" docId={id} canEdit={can.update} isCancelled={status === "cancelled"} /></>}
        dirty={dirty}
        activity={preview ? null : (
          <>
            <DocTimeline docId={id} testId="po-comments" commentsOnly />
            <ActivityFeed docType="po" docId={id} queryKey={[...qk.inventory.po.detail(id), "activity"]} />
          </>
        )}
      >
        {stepBody}
        {bottomLinks}
      </DocPage>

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
          isLoading={!!busyKey}
          onConfirm={current.onConfirm}
          onClose={() => !busyKey && setDialog(null)}
        />
      )}

      <SendPoDialog isOpen={sendOpen} onClose={() => !busyKey && setSendOpen(false)} po={po} onConfirm={send} sending={busyKey === "send"} />
      <ShortCloseDialog isOpen={shortCloseOpen} po={po} onClose={() => !busyKey && setShortCloseOpen(false)} onConfirm={shortClose} isLoading={busyKey === "shortClose"} />
      {/* Delivery schedule of one line (#26): edited while the draft is edited, else shown read-only */}
      <DeliveryScheduleEditor
        isOpen={scheduleFor !== null}
        onClose={() => setScheduleFor(null)}
        itemName={scheduleLine?.itemName || (scheduleFor !== null ? `Line ${scheduleFor + 1}` : "")}
        quantity={scheduleLine?.quantity}
        unit={scheduleLine?.unit}
        value={scheduleLine?.deliverySchedule || NO_ROWS}
        readOnly={!fieldEditing}
        onSave={(rows) => fieldEditing && scheduleFor !== null && editor.setLine(scheduleFor, { deliverySchedule: rows })}
      />
      {/* New supplier while editing: selected on this PO with its details */}
      {fieldEditing && (
        <SupplierFormModal
          isOpen={supplierModalOpen}
          onClose={() => setSupplierModalOpen(false)}
          onSuccess={(created) => {
            if (!created?._id) return;
            editor.suppliers.remember(created);
            editor.setForm((prev) => ({ ...prev, supplier: created._id, ...supplierDetailsOf(created) }));
          }}
          initialValues={{ itemTypes: [...new Set((form?.items || []).map((i) => i.itemType).filter(Boolean))] }}
        />
      )}
    </>
  );
}

