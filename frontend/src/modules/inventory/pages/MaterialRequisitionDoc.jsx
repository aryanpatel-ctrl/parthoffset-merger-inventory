import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Box, Button, Center, Link, Spinner, Text, Textarea, useBreakpointValue,
} from "@chakra-ui/react";
import { Link as RouterLink } from "react-router-dom";
import { qk, useFormDocQuery, useDocActions, useInvalidate, getErrorMessage, STALE } from "../../../api/query";
import { materialRequisitionService, inventorySettingsService } from "../../../api/services/inventoryModule.service";
import { useMultipleDropdowns } from "../../../hooks/useDropdownData";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { useUser } from "../../../Admin/context/UserContext";
import { getTodayForInput } from "../../../utils/dateHelpers";
import { formatNumber } from "../../../shared/doc/format.js";
import {
  DocPage, StatusIndicator, FieldSection, FieldGrid, ActivityFeed, DocNotFound,
  formatDate, URGENCY, mrPageIndicator, reviewIndicatorOf,
} from "../../../shared/doc";
import { ReviewDecisionDialog, ReasonDialog, StepBar } from "../components";
import DocTimeline from "../../../shared/doc/DocTimeline";
import MrItemsGrid from "../components/mr/MrItemsGrid";
import MrItemsTabs from "../components/mr/MrItemsTabs";
import MrRejectedItems from "../components/mr/MrRejectedItems";
import { DecisionBar } from "../components/mr/MrLineDecisions";
import {
  currentDecisionOf, decisionError, decisionPayload, decisionSummary, editDecisionError, editDecisionPayload, isDecisionChanged, qtyError,
  rejectedChoiceError,
} from "../utils/mrLineDecision";
import { mrLateNote, withLateNote } from "../utils/lateDelivery";
import useStepView from "../hooks/useStepView";
import useUnsavedChanges from "../hooks/useUnsavedChanges";
import { useConfirm } from "../../../shared/doc/useConfirm";
import { snapshotOf } from "../utils/unsavedChanges.js";
import { mrPageStepsOf, mrReviewStepsOf, reachedStepOf } from "../utils/stepView.js";
import { gridErrorLine, itemsPayload, validateMr } from "../components/mr/mrForm";
import { mrNotice, mrFlags, jobCardNoOf, customerOf, sobNumbersOf, mrReorderNote, withLeadNote, mrItemsAsAsked, canUndoSend } from "../utils/materialRequisition";
import { DOCSTATUS, docstatusOf, amendedFromOf, docUrlOf, viewUrlOf } from "../utils/docLifecycle";
import JobCardDetailsPopup from "../../process_approval/components/JobCardDetailsPopup";
import AttachmentsPanel from "../components/AttachmentsPanel";
import FlowConnections from "../../../shared/doc/FlowConnections";

const BASE = "/admin/inventory/material-requisition";
// Inventory › Review step 3 (stable, so the items grid does not re-filter on every render)
const isApprovedLine = (r) => (r.review?.decision ? r.review.decision === "approved" : true);
// Waiting for a later decision on an approved MR: on hold, or resubmitted by the requester after a rejection
const isWaitingLine = (r) => ["hold", "pending"].includes(r.review?.decision);
// Rejected by the approver (Review step 3 lists them, so Edit decisions can approve them again)
const isRejectedLine = (r) => r.review?.decision === "rejected";
const OBJECT_ID = /^[0-9a-fA-F]{24}$/;
const sameText = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();

const EMPTY_FORM = { jobCard: "", requestingDepartment: "", urgencyLevel: "normal", requiredDate: "", remarks: "", items: [] };
const URGENCY_OPTIONS = Object.entries(URGENCY).map(([value, u]) => ({ value, label: u.label }));
const unwrap = (res) => (res && typeof res === "object" && "data" in res ? res.data : res);

// Raw MR -> form values (items keep every field, incl. their _id so RFQ / PO lines stay linked)
const FIELD_MAP = {
  jobCard: { type: "id" },
  requiredDate: { type: "date" },
  requestingDepartment: {
    transform: (val, ctx) => {
      const dept = ctx?.department || ctx?.requestingDepartment;
      if (dept && typeof dept === "object") return dept._id || "";
      return dept || val || "";
    },
  },
  urgencyLevel: { transform: (val) => val || "normal" },
  remarks: { default: "" },
  items: { type: "array", default: [], itemMap: { item: { type: "id" }, quantity: { default: "" }, unit: { default: "Pcs" } } },
};

/**
 * Material Requisition document page (UI standard §6): /admin/inventory/material-requisition/:id (a new MR is made
 * on the classic form at /new, routesRegistry CreateForm). One URL per MR, also for approvers: Inventory > Review
 * opens it, and the old /inventory/review/:id redirects here. A draft (or rejected MR) opens editable, a submitted
 * one read-only; "Required by" and "Remarks" stay editable on an approved MR (Update). Header actions, notice
 * line, the one items grid, side panel and activity all follow the MR's status and the user's permissions.
 */
/**
 * reviewMode: opened from Inventory › Review (/inventory/review/:id). Only there an MR waiting for approval can be
 * approved or rejected; the MR's own page (/inventory/material-requisition/:id) only shows its state,
 * never the decision itself.
 */
export default function MaterialRequisitionDoc({ reviewMode = false } = {}) {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { user } = useUser() || {};
  const { showSuccess, showError } = useCustomToast();

  const can = {
    create: hasPermission("materialRequisition_create"),
    update: hasPermission("materialRequisition_update"),
    cancel: hasPermission("materialRequisition_cancel"),
    remove: hasPermission("materialRequisition_delete"),
    approve: hasPermission("materialRequisition_approve"),
    signOff: hasPermission("materialRequisition_substitute_signoff"),
    rfq: hasPermission("vendorRFQ_create"),
    issue: hasPermission("materialIssue_create"),
  };

  // ---------------------------------------------------------------- data
  const [form, setForm] = useState(EMPTY_FORM);
  const [dirty, setDirty] = useState(false);
  const [errors, setErrors] = useState({});
  // The MR's own page opens read-only; Edit unlocks the fields (Save / Cancel) on a draft or rejected MR
  const [editing, setEditing] = useState(false);
  useEffect(() => setEditing(false), [id]);
  // ?edit=1 (the MR list's pencil, via <base>/edit/:id): open in edit mode when the MR can be edited, then drop it
  const [searchParams, setSearchParams] = useSearchParams();
  const wantsEdit = searchParams.get("edit") === "1";
  // Form as loaded (unsaved-changes check before an earlier step is opened)
  const [snapshot, setSnapshot] = useState(null);
  const docQuery = useFormDocQuery({
    entity: qk.inventory.mr,
    id,
    fetchFn: materialRequisitionService.getById,
    fieldMap: FIELD_MAP,
    setFormData: (data) => {
      const loaded = { ...EMPTY_FORM, ...data };
      setForm(loaded);
      setSnapshot(snapshotOf(loaded));
      setDirty(false);
      setErrors({});
    },
    onError: () => {},
  });
  const mr = docQuery.data || null;

  // Step bar (Draft, Submitted, Approved / Rejected, Fulfilled): a finished step opens read-only (?step=<n>)
  // with what happened at it; with unsaved edits the user is asked to discard them first
  const formChanged = useUnsavedChanges(form, snapshot);
  // The MR's own page: Fill Form → Submitted for approval (→ Rejected); Inventory › Review: Fill Form → Review →
  // Approved (Send for RFQ)
  const pageSteps = reviewMode ? mrReviewStepsOf(mr) : mrPageStepsOf(mr);
  const stepView = useStepView({
    currentStep: pageSteps.currentStep,
    maxStep: pageSteps.maxStep,
    reachedStep: reachedStepOf("mr", mr),
    isCancelled: mr?.mrStatus === "cancelled",
    isCreate: false,
    loaded: !!mr,
    isDirty: formChanged,
    onDiscard: () => {
      if (snapshot) setForm(snapshotOf(snapshot));
      setDirty(false);
      setErrors({});
      setEditing(false);
    },
  });
  const viewingPast = stepView.isViewingPast;
  // The step whose data the page shows: the one clicked, else the current one (all done / cancelled: its last data)
  const bodyStep = stepView.viewStep || (stepView.currentStep === 0 ? 1 : Math.min(stepView.currentStep, 3));
  // One source for every availability / procurement number (any status)
  const planQuery = useQuery({
    queryKey: [...qk.inventory.mr.detail(id), "rfq-plan"],
    queryFn: ({ signal }) => materialRequisitionService.getRfqPlan(id, { signal }).then(unwrap),
    enabled: !!id,
    staleTime: STALE.doc,
    meta: { silent: true },
  });
  const plan = planQuery.data || null;
  const connQuery = useQuery({
    queryKey: [...qk.inventory.mr.detail(id), "connections"],
    queryFn: ({ signal }) => materialRequisitionService.getConnections(id, { signal }).then(unwrap),
    enabled: !!id,
    staleTime: STALE.doc,
    meta: { silent: true },
  });
  const connections = connQuery.data || null;

  // Departments: only while the department can be chosen
  const status = mr?.mrStatus || "draft";
  const docstatus = docstatusOf(mr, "mr");
  const flags = useMemo(() => mrFlags(mr, plan), [mr, plan]);
  const draftLike = docstatus === DOCSTATUS.DRAFT && ["draft", "rejected"].includes(status);
  const editable = !viewingPast && !!mr && draftLike && can.update && (reviewMode || editing);
  const jobCardLinked = !!mr?.jobCard;
  // A rejected Job Card MR is unlocked so the requester can correct the items before resubmitting
  // A main MR from a Job Card keeps the Job Card's lines; a supplementary draft asks its own extra quantities
  const itemsEditable = editable && (!jobCardLinked || status === "rejected" || mr?.mrType === "supplementary");
  // Required by / Remarks are not changed after the submit (MR page and Review: user decision 2026-10-22)
  const onSubmitEditable = false;
  useEffect(() => {
    // Review waits until it knows what can be decided (the effect after startEditing)
    if (!wantsEdit || !mr || reviewMode) return;
    if (draftLike && can.update) setEditing(true);
    setSearchParams((prev) => { const next = new URLSearchParams(prev); next.delete("edit"); return next; }, { replace: true });
  }, [wantsEdit, mr]); // eslint-disable-line react-hooks/exhaustive-deps

  const { data: dropdowns, loading: dropdownsLoading } = useMultipleDropdowns({
    departments: { endpoint: "/department", params: { status: 1, limit: 500 }, filter: (d) => d.status === 1 },
  }, { enabled: editable });
  const departments = dropdowns.departments || [];

  // ---------------------------------------------------------------- editing
  const change = useCallback((field, value) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    setDirty(true);
    setErrors((prev) => (prev[field] ? { ...prev, [field]: null } : prev));
  }, []);
  const changeItems = useCallback((items) => {
    setForm((prev) => ({ ...prev, items }));
    setDirty(true);
    setErrors((prev) => {
      const next = { ...prev };
      Object.keys(next).forEach((k) => { if (k === "items" || k.startsWith("row_")) delete next[k]; });
      return next;
    });
  }, []);

  // Department for the API (owner 2026-11-21: only from the Department master): its id; an older MR's saved text
  // ("Production") matched to a department by name, else left as saved
  const departmentPayload = (value) => {
    if (!value) return {};
    if (OBJECT_ID.test(value)) return { department: value };
    const byName = departments.find((d) => sameText(d.name, value));
    if (byName) return { department: byName._id };
    return {};
  };
  // The version the form was loaded at (form.__v, as every loaded field) goes back with the save: a save made on an
  // older copy is refused, never overwrites (#63)
  const payload = () => ({
    ...(form.__v !== undefined && form.__v !== null && form.__v !== "" ? { __v: form.__v } : {}),
    jobCard: form.jobCard || undefined,
    requiredDate: form.requiredDate,
    urgencyLevel: form.urgencyLevel,
    remarks: form.remarks || "",
    items: itemsPayload(form.items),
    ...departmentPayload(form.requestingDepartment),
  });

  // ---------------------------------------------------------------- actions
  const act = useDocActions(qk.inventory.mr, id, "mr");
  const invalidate = useInvalidate();
  const [busyKey, setBusyKey] = useState(null);
  const [decision, setDecision] = useState(null); // "lines": the line-by-line decision dialog
  const [confirm, confirmDialog] = useConfirm();
  const [cancelOpen, setCancelOpen] = useState(false);
  // Per-line review (Inventory › Review): { [lineId]: { decision, approvedQty, reason } }, the ticked
  // lines (one decision for many at once) and each line's problem
  const [lineDecisions, setLineDecisions] = useState({});
  const [ticked, setTicked] = useState(new Set());
  const [lineErrors, setLineErrors] = useState({});
  const heldLines = (mr?.items || []).filter((l) => l.review?.decision === "hold");
  // Rejected items of an approved MR still waiting for the requester (MR page, third step "Rejected items")
  const rejectedOpenLines = (mr?.items || []).filter((l) => l.review?.decision === "rejected" && !l.review?.rejectionAccepted);
  const partlyRejected = !reviewMode && !!mr?.approvedAt && ["approved", "partially_fulfilled"].includes(mr?.mrStatus) && rejectedOpenLines.length > 0;
  // Every line that was ever rejected (kept on the third step for traceability, user decision 2026-10-23)
  const rejectedTrailLines = (mr?.items || []).filter((l) => (l.rejectionLog || []).some((e) => e?.event === "rejected")
    || l.review?.decision === "rejected" || (l.review?.decision === "pending" && !l.review?.sentBack));
  // Resubmitted by the requester (not the lines the buyer sent back: those are Review's, not the MR side's)
  const resubmittedByRequester = (mr?.items || []).filter((l) => l.review?.decision === "pending" && !l.review?.sentBack).length;
  // The requester's choice per rejected item: { [lineId]: { action: "resubmit" | "accept", quantity } }
  const [rejectedChoices, setRejectedChoices] = useState({});
  const setRejectedChoice = useCallback((lineId, value) => setRejectedChoices((prev) => ({ ...prev, [lineId]: value })), []);
  const [jobCardPopupId, setJobCardPopupId] = useState(null);

  const showErrors = (errs) => {
    setErrors(errs);
    const first = Object.keys(errs)[0];
    const el = first && (first === "items" || first.startsWith("row_")
      ? document.getElementById("mr-items")
      : document.querySelector(`[data-field="${first}"]`));
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  };

  // A refusal of the server that belongs to the date or to the lines is shown there (inline), not only as a toast.
  // Not editing (a Submit from the read-only page): the date or lines are not on screen as boxes, so it stays a toast.
  const serverRefusal = (error, title, fallback) => {
    const text = getErrorMessage(error, fallback);
    if (editable) {
      if (/required (by )?date|required by|in the past/i.test(text)) { showErrors({ requiredDate: text }); return; }
      if (/^Line \d+|repeats line|quantity|is inactive/i.test(text)) { showErrors({ items: text.replace(/\.$/, "") }); return; }
    }
    showError(title, text);
  };

  // Cancel in edit mode: the saved values come back and the page is read-only again
  // Something typed that is not saved: asked first (the button is Cancel, but a click by mistake loses the typing)
  const discardEdits = async () => {
    if (dirty && !(await confirm({ title: "Discard changes?", text: "What you changed on this page and did not save will be lost.", action: "Discard", cancel: "Keep editing", danger: true }))) return;
    if (snapshot) setForm(snapshotOf(snapshot));
    setDirty(false);
    setErrors({});
    setRejectedChoices({});
    setEditing(false);
  };

  // Rejected items: resubmitted ones go back to Inventory › Review, accepted ones are dropped
  const handleResolveRejected = async () => {
    setBusyKey("resolve");
    try {
      const lines = rejectedOpenLines.map((l) => {
        const c = rejectedChoices[String(l._id)] || {};
        return c.action === "resubmit" ? { lineId: String(l._id), action: "resubmit", quantity: Number(c.quantity) } : { lineId: String(l._id), action: "accept" };
      });
      const response = await act(materialRequisitionService.resolveRejectedLines, id, lines);
      showSuccess(lines.some((l) => l.action === "resubmit") ? "Sent back for review" : "Rejection accepted", response?.message || (lines.some((l) => l.action === "resubmit") ? "The items are waiting in Review again" : "The rejected items were dropped"));
      setRejectedChoices({});
      setEditing(false);
    } catch (error) {
      showError("Not saved", getErrorMessage(error, "Could not save the choices"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleSave = async () => {
    // Nothing changed: Save only closes edit mode
    if (!dirty && !onSubmitEditable) { setEditing(false); return; }
    const allowOnSubmit = onSubmitEditable;
    const errs = validateMr(form, { allowOnSubmit });
    if (Object.keys(errs).length) return showErrors(errs);
    setBusyKey("save");
    try {
      if (allowOnSubmit) {
        await act(materialRequisitionService.update, id, { remarks: form.remarks || "", requiredDate: form.requiredDate, ...(form.__v !== undefined && form.__v !== null && form.__v !== "" ? { __v: form.__v } : {}) });
        setDirty(false);
        showSuccess("Saved", "Required by and remarks updated");
      } else {
        await act(materialRequisitionService.update, id, payload());
        setDirty(false);
        // Stays in edit mode: the button now offers Submit for approval (Cancel goes back to view mode)
        showSuccess("Saved", `${mr?.requisitionNo || "The MR"} was saved`);
      }
    } catch (error) {
      serverRefusal(error, "Could not save", "Failed to save");
    } finally {
      setBusyKey(null);
    }
  };

  const handleSubmitForApproval = async () => {
    const errs = validateMr(form);
    if (Object.keys(errs).length) {
      // Read-only page: the boxes are not shown, so say it
      if (!editable) return showError("Could not submit", gridErrorLine(errs) || Object.values(errs)[0]);
      return showErrors(errs);
    }
    setBusyKey("submit");
    try {
      // From edit mode: unsaved changes are saved first, so nothing typed is lost
      if (dirty) {
        await act(materialRequisitionService.update, id, payload());
        setDirty(false);
      }
      await act(materialRequisitionService.submit, id);
      setEditing(false);
      showSuccess("Submitted", `${mr?.requisitionNo || "The MR"} was sent for approval`);
    } catch (error) {
      serverRefusal(error, "Could not submit", "Failed to submit");
    } finally {
      setBusyKey(null);
    }
  };

  // The review version the page decided on (review steps so far): another approver's decision since is refused by
  // the server ("changed in the meantime, reload") and the refusal reloads the MR (useDocMutation)
  const reviewVersion = (mr?.reviewHistory || []).length;
  // Line by line (ReviewDecisionDialog "lines" / "release"): the decision of each line that can be decided
  const openLineDecision = () => {
    const errs = {};
    decidableRows.forEach((row) => {
      const problem = decisionError(lineDecisions[String(row._id)], row);
      if (problem) errs[String(row._id)] = problem;
    });
    setLineErrors(errs);
    const first = Object.keys(errs)[0];
    if (first) {
      // Each line says what is wrong under it (no toast as well); the page goes to the lines
      document.getElementById("mr-items")?.scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }
    setDecision("lines");
  };
  // Cancel (Review edit mode): back to view mode; choices not submitted are dropped
  const stopReviewEditing = () => {
    setEditing(false);
    setLineDecisions({});
    setTicked(new Set());
    setLineErrors({});
  };
  // An earlier step opened while editing in Review: editing stops (choices not submitted are dropped)
  useEffect(() => {
    if (reviewMode && viewingPast && editing) stopReviewEditing();
  }, [reviewMode, viewingPast]); // eslint-disable-line react-hooks/exhaustive-deps
  const handleLineDecision = async (comment) => {
    setBusyKey("decision");
    try {
      const lines = decidableRows.map((row) => decisionPayload(String(row._id), lineDecisions[String(row._id)], row));
      const response = await act(materialRequisitionService.reviewLines, id, { comment, lines, reviewVersion });
      showSuccess("Reviewed", response?.message || `${mr?.requisitionNo || "The MR"} was reviewed`);
      setDecision(null);
      stopReviewEditing();
      // Something approved: the page stays and moves to step 3 (Send for RFQ); all held / all rejected: back to the list
      const outcome = response?.data?.outcome || response?.outcome;
      if (reviewMode && !["approved", "released"].includes(outcome)) navigate("/admin/inventory/review");
    } finally {
      setBusyKey(null);
    }
  };

  // Inventory › Review step 3: an approved line goes to the RFQ page ("Waiting for RFQ"), one line at a time
  const [sendingLineId, setSendingLineId] = useState(null);
  const handleSendForRfq = async (lineId) => {
    setBusyKey("send");
    setSendingLineId(lineId);
    try {
      await act(materialRequisitionService.sendForRfq, id, [lineId]);
      const line = (mr?.items || []).find((l) => String(l._id) === String(lineId));
      showSuccess("Sent for RFQ", `${line?.itemName || "The item"} is now waiting on the RFQ page.`);
      invalidate("rfq");
    } catch (error) {
      showError("Not sent", getErrorMessage(error, "Could not send it for RFQ"));
    } finally {
      setBusyKey(null);
      setSendingLineId(null);
    }
  };

  // Inventory › Review step 3: a sent line back to "not sent" (only while it is in no RFQ / PO)
  const handleUndoSend = async (lineId) => {
    setBusyKey("send");
    setSendingLineId(lineId);
    try {
      await act(materialRequisitionService.undoSend, id, [lineId]);
      const line = (mr?.items || []).find((l) => String(l._id) === String(lineId));
      showSuccess("Taken back", `${line?.itemName || "The item"} is no longer on the RFQ page.`);
      invalidate("rfq");
    } catch (error) {
      showError("Not taken back", getErrorMessage(error, "Could not take it back"));
    } finally {
      setBusyKey(null);
      setSendingLineId(null);
    }
  };

  const handleCancel = async (reason) => {
    setBusyKey("cancel");
    try {
      await act(materialRequisitionService.cancel, id, { reason });
      showSuccess("Cancelled", `${mr?.requisitionNo || "The MR"} was cancelled`);
      setCancelOpen(false);
    } finally {
      setBusyKey(null);
    }
  };

  const openJobCard = () => setJobCardPopupId(String(mr?.jobCard?._id || mr?.jobCard || ""));

  // ---------------------------------------------------------------- head (doc §6.3)

  let primaryAction = null;
  let secondaryAction = null;
  // More plain buttons in the head (the MR's own page: Cancel MR next to Edit on a draft)
  const extraActions = [];
  const actionsMenu = [];
  const groups = [];

  // Segregation of duties by role (user decision 2026-10-25): the requester decides on their own MR only with the
  // own right "Approve own MR" (materialRequisition_approveOwn; Super Admin holds it). The approval rules say which
  // own rights the signed-in user holds; the server's rule stays the final check (materialRequisition.service)
  const approvalRules = useQuery({
    queryKey: ["inventory", "settings", "approval-rules"],
    queryFn: async ({ signal }) => (await inventorySettingsService.getApprovalRules({ signal }))?.data ?? null,
    staleTime: 60 * 1000,
  });
  const requesterId = String(mr?.requestedBy?._id || mr?.requestedBy || "");
  const isRequester = !!requesterId && !!user?._id && requesterId === String(user._id);
  // The requester may approve only with the own right; the server checks again
  const selfApprovalAllowed = !!approvalRules.data?.ownRights?.mr;
  const ownMrRight = approvalRules.data?.ownRightLabels?.mr || "Approve own MR";
  // The requester does nothing in Review on his own MR (Edit greyed with the reason), unless his role holds the own right
  // A Job Card's MR is no person's own request: its quantities come from the Job Card, and whoever pressed its Create MR
  // reviews it too (owner 2026-11-11; the server's rule is the same)
  const requesterBlocked = isRequester && !selfApprovalAllowed && !mr?.systemDemand;
  const mayDecide = !!mr && flags.awaiting && can.approve && !requesterBlocked;
  // The decision is made only in Inventory › Review (reviewMode); the MR's own page has no decision button at all
  // Review opens in view mode, like the MR page (user decision 2026-10-23): nothing can be decided or sent until Edit
  // (worked out also while an earlier step is shown: Edit stays visible and takes the user back to the current step)
  const mayRelease = reviewMode && !!mr && flags.approvedOpen && heldLines.length > 0 && can.approve && (!isRequester || selfApprovalAllowed);
  const maySend = reviewMode && !!mr && flags.approvedOpen && can.approve && (plan?.summary?.itemsToSend || 0) > 0;
  // A line sent for RFQ that no RFQ / PO uses yet: Edit leads to its Undo send (the RFQ column), also on a later visit
  const mayUndoSend = reviewMode && !!mr && flags.approvedOpen && can.approve && (mr.items || []).some((l, i) => {
    const p = (plan?.items || []).find((x) => x.index === i);
    return canUndoSend({ ...l, ...(p || {}), review: l.review });
  });
  const canDecide = reviewMode && mayDecide && !viewingPast && editing;
  // An approved MR with items on hold: the approver releases them (approve / reject, or hold longer) in Review
  // Rejected items the requester changed and sent back; with the items on hold they wait for a later decision, taken
  // on step 3 ("Waiting for your decision") so the approved items there stay reachable (user decision 2026-10-23)
  const resubmittedLines = (mr?.items || []).filter((l) => l.review?.decision === "pending");
  const mayRereview = reviewMode && !!mr && flags.approvedOpen && resubmittedLines.length > 0 && can.approve && !requesterBlocked;
  const waitingLines = (mr?.items || []).filter(isWaitingLine);
  const rejectedLines = (mr?.items || []).filter(isRejectedLine);
  // Edit decisions (user decision 2026-10-25): on an approved, open MR every line shows Approve / Hold / Reject with its
  // decision as it stands; a changed line asks its reason; lines an RFQ / PO / issue holds, or sent for RFQ (Undo send
  // first), are greyed with why. Held and resubmitted items are decided the same way (step 3, edit mode, one Save)
  // What cannot change and why (an RFQ / PO / issue holds the line, sent for RFQ; the requester): asked when Review
  // shows an approved MR
  const locksQuery = useQuery({
    queryKey: [...qk.inventory.mr.detail(id), "decision-locks"],
    queryFn: ({ signal }) => materialRequisitionService.getDecisionLocks(id, { signal }).then(unwrap),
    enabled: !!id && reviewMode && !!flags.approvedOpen && can.approve,
    staleTime: STALE.doc,
    meta: { silent: true },
  });
  const decisionLocks = useMemo(() => {
    const out = {};
    const data = locksQuery.data;
    (data?.lines || []).forEach((l) => { if (data.selfLocked || l.locked) out[l.lineId] = data.selfLocked || l.locked; });
    return out;
  }, [locksQuery.data]);
  const locksLoading = reviewMode && !!flags.approvedOpen && can.approve && locksQuery.isPending;
  // Some line can still change (every line sent / in an RFQ / PO: nothing to edit)
  const anyEditableLine = (mr?.items || []).some((l) => !decisionLocks[String(l._id)]);
  const mayEditDecisions = reviewMode && !!mr && flags.approvedOpen && can.approve && !requesterBlocked && !locksLoading && anyEditableLine;
  // Edit mode on step 3 shows the decision editors even when every line is locked (Edit was opened for Undo send)
  const editingDecisions = reviewMode && !!mr && flags.approvedOpen && can.approve && !requesterBlocked && editing && !viewingPast;
  // Edit (MR page and Review): from an earlier step it goes back to the current one first
  const startEditing = () => {
    if (viewingPast) stepView.backToCurrent();
    // An RFQ / PO made since the page loaded locks its lines: asked again
    if (reviewMode && flags.approvedOpen) locksQuery.refetch();
    setEditing(true);
  };
  // ?edit=1 in Review (the Review list's pencil): edit mode once the plan and approval rules are loaded, when there is
  // something to decide or send (otherwise the page stays in view mode with Edit greyed out and its reason)
  useEffect(() => {
    if (!reviewMode || !wantsEdit || !mr || planQuery.isPending || approvalRules.isPending || locksLoading) return;
    if (!requesterBlocked && (mayDecide || mayRelease || maySend || mayRereview || mayUndoSend || mayEditDecisions)) startEditing();
    setSearchParams((prev) => { const next = new URLSearchParams(prev); next.delete("edit"); return next; }, { replace: true });
  }, [reviewMode, wantsEdit, mr, planQuery.isPending, approvalRules.isPending, locksLoading]); // eslint-disable-line react-hooks/exhaustive-deps
  // Every line is decided while waiting for review, and every line again when an approved MR's decisions are edited
  const reviewIds = useMemo(
    // Another paper taken for a line (owner 2026-11-23) follows that line's decision: never decided on its own
    () => new Set((canDecide || editingDecisions ? mr?.items || [] : []).filter((l) => !l.alternativeOf).map((l) => String(l._id))),
    [canDecide, editingDecisions, mr],
  );
  const decidableRows = (mr?.items || []).filter((l) => reviewIds.has(String(l._id)));
  // Decisions of the lines that can be decided: approve by default, a line decided before keeps that decision. A
  // background refresh keeps what the approver already entered (only lines that are new or no longer decidable
  // change); another MR starts afresh
  const reviewKey = [...reviewIds].sort().join(",");
  const filledFor = useRef(null);
  useEffect(() => {
    const sameMr = filledFor.current === (mr?._id || null);
    filledFor.current = mr?._id || null;
    if (!sameMr) {
      setTicked(new Set());
      setLineErrors({});
    }
    setLineDecisions((prev) => {
      const keep = sameMr ? prev : {};
      const next = {};
      (mr?.items || []).forEach((l) => {
        const lineId = String(l._id);
        if (!reviewIds.has(lineId)) return;
        if (keep[lineId]) { next[lineId] = keep[lineId]; return; }
        const r = l.review || {};
        // Edit decisions: the decision as it stands (a resubmitted item: nothing chosen)
        if (editingDecisions) { next[lineId] = currentDecisionOf(l); return; }
        // Nothing chosen beforehand: the approver picks Approve, Hold or Reject for every line (user decision 2026-10-22)
        // A resubmitted item ("pending") starts with nothing chosen too
        next[lineId] = r.decision && r.decision !== "pending" ? { decision: r.decision, approvedQty: r.approvedQty ?? undefined, reason: r.reason || "" } : {};
      });
      return next;
    });
  }, [mr?._id, reviewKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const setLineDecision = useCallback((lineId, value) => {
    setLineDecisions((prev) => ({ ...prev, [lineId]: value }));
    setLineErrors((prev) => (prev[lineId] ? { ...prev, [lineId]: "" } : prev));
  }, []);
  const toggleTicked = useCallback((lineId) => setTicked((prev) => {
    const next = new Set(prev);
    if (next.has(lineId)) next.delete(lineId); else next.add(lineId);
    return next;
  }), []);
  const applyToTicked = (decisionKey) => setLineDecisions((prev) => {
    const next = { ...prev };
    ticked.forEach((lineId) => { next[lineId] = { ...(prev[lineId] || {}), decision: decisionKey }; });
    return next;
  });
  // Items still without a decision (Submit decision waits for all of them): the first review, every item
  const undecidedCount = canDecide ? decidableRows.filter((r) => !lineDecisions[String(r._id)]?.decision).length : 0;
  // A wrong approved quantity (more than asked, 0 or below) holds Submit decision / Save too, naming the item
  const badQtyRow = (canDecide || editingDecisions) ? decidableRows.find((r) => qtyError(lineDecisions[String(r._id)], r)) : null;
  const badQtyTip = badQtyRow ? `${badQtyRow.itemName}: ${qtyError(lineDecisions[String(badQtyRow._id)], badQtyRow)}` : undefined;
  // Edit decisions: each line's decision as it stands (stable per MR, so the memoised editors stay put) and what changed
  const initialDecisions = useMemo(
    () => (editingDecisions ? Object.fromEntries((mr?.items || []).map((l) => [String(l._id), currentDecisionOf(l)])) : null),
    [editingDecisions, mr],
  );
  // A line locked since it was changed (e.g. sent for RFQ in this edit) does not go
  const changedRows = editingDecisions
    ? decidableRows.filter((r) => !decisionLocks[String(r._id)] && isDecisionChanged(lineDecisions[String(r._id)], initialDecisions?.[String(r._id)], r))
    : [];
  // Resubmitted items are decided together (the requester sent them back together): once one is, all of them
  const pendingUndecided = changedRows.some((r) => r.review?.decision === "pending")
    ? resubmittedLines.filter((r) => !lineDecisions[String(r._id)]?.decision).length : 0;
  // Save on step 3 (Edit decisions): only the changed lines go; a change without its reason is shown on its line
  const handleSaveDecisions = async () => {
    const errs = {};
    changedRows.forEach((row) => {
      const problem = editDecisionError(lineDecisions[String(row._id)], initialDecisions?.[String(row._id)], row);
      if (problem) errs[String(row._id)] = problem;
    });
    setLineErrors(errs);
    const first = Object.keys(errs)[0];
    if (first) {
      document.getElementById("mr-items")?.scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }
    setBusyKey("decision");
    try {
      const lines = changedRows.map((row) => editDecisionPayload(String(row._id), lineDecisions[String(row._id)], row));
      const response = await act(materialRequisitionService.editDecisions, id, { lines, reviewVersion });
      showSuccess("Saved", response?.message || "The decisions were saved");
      stopReviewEditing();
      invalidate("rfq");
      // Every item rejected: the MR went back to the requester; back to the queue
      const outcome = response?.data?.outcome || response?.outcome;
      if (outcome === "rejected") navigate("/admin/inventory/review");
    } catch (error) {
      showError("Not saved", getErrorMessage(error, "Could not save the decisions"));
    } finally {
      setBusyKey(null);
    }
  };
  const menu = [];

  if (!reviewMode) {
    // The MR's own page (user decision 2026-10-22): read-only first; Edit → Save / Cancel; Submit for approval; and
    // Create ▸ Supplementary MR on an approved Job Card MR. No ⋯ menu and no other actions here
    // Edit and Cancel are plain buttons that never fold into a ⋯ menu (extraActions), and Edit shows on every step:
    // from an earlier step it goes back to the current one (user decision 2026-10-23: the button must not vanish)
    // View mode shows only Edit; every action is in edit mode (user decision 2026-10-23)
    if (mr && draftLike && can.update) {
      if (editing && !viewingPast) {
        // Two buttons only (ERPNext style): unsaved changes → Save; all saved → Submit for approval. Cancel MR is a red
        // link at the bottom of the page (draft only), away from these
        extraActions.push({ label: "Cancel", onClick: discardEdits });
        primaryAction = dirty
          ? { label: "Save", onClick: handleSave, isLoading: busyKey === "save", shortcut: "mod+s" }
          : { label: "Submit for approval", onClick: handleSubmitForApproval, isLoading: busyKey === "submit", shortcut: "mod+s" };
      } else {
        extraActions.push({ label: "Edit", onClick: startEditing });
      }
    }
    // Partly rejected (third step): view mode only Edit; edit mode Cancel + one button, enabled once every rejected
    // item has a choice (Resubmit with a quantity above 0, or Accept rejection)
    if (partlyRejected && can.update) {
      if (editing && !viewingPast) {
        extraActions.push({ label: "Cancel", onClick: discardEdits });
        const firstProblem = rejectedOpenLines.map((l) => ({ l, p: rejectedChoiceError(rejectedChoices[String(l._id)]) })).find((x) => x.p);
        const anyResubmit = rejectedOpenLines.some((l) => rejectedChoices[String(l._id)]?.action === "resubmit");
        primaryAction = {
          label: anyResubmit ? "Resubmit for review" : "Accept rejection",
          onClick: handleResolveRejected,
          isLoading: busyKey === "resolve",
          isDisabled: !!firstProblem,
          tooltip: firstProblem ? `${firstProblem.l.itemName}: ${firstProblem.p}` : undefined,
        };
      } else {
        extraActions.push({ label: "Edit", onClick: startEditing });
      }
    }
    // Once submitted the MR side does nothing by hand (Inventory › Review takes it from there): no Cancel MR, Close,
    // Re-open or Amend here; Delete is on the MR list
    const jobCardId = String(mr?.jobCard?._id || mr?.jobCard || "");
    if (mr && flags.approvedOpen && jobCardId && can.create && mr.mrType !== "supplementary" && !mr.isReorder) {
      groups.push({
        label: "Create",
        isPrimary: true,
        items: [{ label: "Supplementary MR (extra material)", onClick: () => navigate(`/admin/inventory/material-requisition/new?jobCardId=${jobCardId}`) }],
      });
    }
  } else if (mr && (viewingPast || !editing)) {
    // Inventory › Review opens in view mode (user decision 2026-10-23). Edit is always shown on an MR in review or
    // approved, on every step, so it never seems to vanish: greyed out with the reason while loading or when there is
    // nothing the user can decide or send
    // A Job Card's MR is reviewed as any MR, item by item (owner 2026-11-11), and its short items sent for RFQ once approved
    if (can.approve && (flags.awaiting || flags.approvedOpen)) {
      const loading = planQuery.isPending || approvalRules.isPending || locksLoading;
      const actionable = !requesterBlocked && (mayDecide || mayRelease || maySend || mayRereview || mayUndoSend || mayEditDecisions);
      const why = loading ? "Loading…"
        : requesterBlocked ? `You raised this MR: only a role with '${ownMrRight}' may decide it`
          : flags.approvedOpen && !anyEditableLine ? "Every item is sent for RFQ or in an RFQ / PO: nothing to change here"
            : "Nothing to decide or send on this MR";
      primaryAction = { label: "Edit", onClick: startEditing, shortcut: "mod+e", isDisabled: loading || !actionable, tooltip: loading || !actionable ? why : undefined };
    }
  } else if (mr) {
    // Inventory › Review, in edit mode (user decision 2026-10-22): one button per step, nothing in a menu, and Cancel
    //  step 2 Review: Submit decision (each line Approve / Hold / Reject, nothing chosen beforehand)
    //  step 3 Approved: Send for RFQ on each approved line (the RFQ column); held items: Submit decision for them
    extraActions.push({ label: "Cancel", onClick: stopReviewEditing });
    if (canDecide) {
      // Enabled only once every item has a decision (user decision 2026-10-22)
      primaryAction = {
        label: "Submit decision", onClick: openLineDecision, isLoading: busyKey === "decision", shortcut: "mod+s",
        isDisabled: undecidedCount > 0 || !!badQtyRow,
        tooltip: undecidedCount > 0 ? `Choose Approve, Hold or Reject for every item (${undecidedCount} left)` : badQtyTip,
      };
    } else if (editingDecisions) {
      // Approved (and also once sent): Send for RFQ is on each approved line (the RFQ column); every decision can be
      // changed here (held and resubmitted items decided too): Save sends the changed lines
      primaryAction = {
        label: "Save", onClick: handleSaveDecisions, isLoading: busyKey === "decision", shortcut: "mod+s",
        isDisabled: !changedRows.length || pendingUndecided > 0 || !!badQtyRow,
        tooltip: !changedRows.length ? "Change a decision first"
          : pendingUndecided > 0 ? `Choose Approve, Hold or Reject for every resubmitted item (${pendingUndecided} left)` : badQtyTip,
      };
    }
  }

  // ---------------------------------------------------------------- notice (doc §6.4)
  // The MR's own page says only what concerns the requirement (Job Card changes, where a re-order comes from,
  // rejected / cancelled / closed); stock, approval decisions and purchasing are for Inventory › Review and the
  // RFQ / PO pages (user decision 2026-10-22)
  const baseNotice = withLeadNote(
    reviewMode
      ? withLateNote(mrNotice(mr, plan, { editable }), ["approved", "partially_fulfilled"].includes(status) ? mrLateNote(mr, plan) : "")
      : mrNotice(mr, plan, { editable, requirementOnly: true }),
    mrReorderNote(plan, { requirementOnly: !reviewMode }),
  );
  // Waiting for a decision: it is taken in Inventory › Review, never on the MR's own page
  // Per-line review: what was decided, and where held items are released
  const decidedSummary = (() => {
    if (!reviewMode || bodyStep !== 2) return "";
    // As decided: against the quantity asked then (review.askedQty; a substitute accepted later lowers the line only)
    const decided = (mr?.items || []).filter((l) => l.review?.decision)
      .map((l) => (l.review.askedQty !== undefined && l.review.askedQty !== null ? { ...l, quantity: Number(l.review.askedQty) } : l));
    if (!decided.length || decided.every((l) => l.review.decision === "approved" && !(l.review.approvedQty < l.quantity))) return "";
    const asSaved = Object.fromEntries(decided.map((l) => [String(l._id), { ...l.review }]));
    return `Items: ${decisionSummary(decided, asSaved)}.${heldLines.length && !reviewMode && flags.approvedOpen ? " Held items are released in Inventory › Review." : ""}`;
  })();
  const reviewNote = [!reviewMode && flags.awaiting ? "Approval is done in Inventory › Review." : "", decidedSummary].filter(Boolean).join(" ");
  const pageNotice = reviewNote
    ? (baseNotice ? { ...baseNotice, text: `${baseNotice.text} ${reviewNote}`, ...(baseNotice.segments ? { segments: [...baseNotice.segments, ` ${reviewNote}`] } : {}) } : { color: "blue", text: reviewNote })
    : baseNotice;
  // Inventory › Review: each step says only what concerns it (a step clicked back to: no notice)
  const sentNote = mr?.sentForRfqAt ? `Sent for RFQ on ${formatDate(mr.sentForRfqAt)}${mr.sentForRfqBy?.name ? ` by ${mr.sentForRfqBy.name}` : ""}.` : "";
  const awaitingSend = reviewMode && stepView.currentStep === 3 && flags.approvedOpen && mr?.awaitingRfqSend === true;
  // Review, approved (step 3 and after): only Review's own state, never buying progress (that is on the RFQ / PO
  // pages): what waits for a decision, what is still to be sent for RFQ, else when it was sent
  const approvedNotice = (() => {
    const parts = [];
    let color = "blue";
    const byBuyer = resubmittedLines.filter((l) => l.review?.sentBack).length;
    // Added on the Job Card, or asked more of, after the MR was approved (owner 2026-11-23): the MR stays approved
    const byJobCard = resubmittedLines.filter((l) => l.review?.jobCard).length;
    const byRequester = resubmittedLines.length - byBuyer - byJobCard;
    if (byJobCard) {
      parts.push(`The Job Card added or asks more of ${byJobCard} item${byJobCard > 1 ? "s" : ""} after this MR was approved: decide ${byJobCard > 1 ? "them" : "it"} under "Waiting for your decision" (Edit). The approved items carry on.`);
      color = "orange";
    }
    if (byRequester) {
      parts.push(`${byRequester} rejected item${byRequester > 1 ? "s were" : " was"} changed and sent back by the requester.`);
      color = "orange";
    }
    if (byBuyer) {
      parts.push(`${byBuyer} item${byBuyer > 1 ? "s were" : " was"} sent back by the buyer.`);
      color = "orange";
    }
    if (heldLines.length) {
      parts.push(`${heldLines.length} item${heldLines.length > 1 ? "s are" : " is"} on hold.`);
      color = "orange";
    }
    if (parts.length) parts.push('Decide under "Waiting for your decision" (Edit).');
    if (awaitingSend && (plan?.summary?.itemsToSend || 0) > 0) parts.push("Send each approved item for RFQ with its button (Edit): it then waits on the RFQ page.");
    if (!parts.length && awaitingSend) return { color: "green", text: "Approved. Nothing to buy: everything approved is in stock, in an RFQ or ordered." };
    if (!parts.length) return sentNote ? { color: "blue", text: sentNote } : null;
    return { color, text: parts.join(" ") };
  })();
  const stepNotice = !reviewMode
    ? (partlyRejected && !viewingPast
      ? { color: "red", text: `${rejectedOpenLines.length} item${rejectedOpenLines.length > 1 ? "s were" : " was"} rejected by the approver. Click Edit, then Resubmit (change the quantity if needed) or Accept rejection.` }
      : !viewingPast && resubmittedByRequester > 0
        ? { color: "orange", text: `${resubmittedByRequester} resubmitted item${resubmittedByRequester > 1 ? "s are" : " is"} waiting for the approver.` }
        : pageNotice)
    : viewingPast ? null
      // The requester opens their own MR in Review: said plainly who decides it (user, 2026-10-25)
      : requesterBlocked && (flags.awaiting || flags.approvedOpen) ? { color: "orange", text: `You raised this MR: only a role with '${ownMrRight}' may decide it or change its decisions. Ask another approver, or log in as one.` }
      : flags.approvedOpen && stepView.currentStep >= 3 ? approvedNotice
        : pageNotice;
  // A line short after a return (rejected at QC, settled by a debit note): the re-order MR that asks for it again
  const reorderNote = viewingPast ? "" : (mr?.items || []).filter((l) => (l.reorderedOn || []).length).map((l) => {
    const unit = l.unit || l.uom || "";
    return `${l.itemName}: ${l.reorderedOn.map((r) => `${formatNumber(r.quantity)} ${unit} short, asked again on ${r.number || "a re-order MR"}`).join("; ")}.`;
  }).join(" ");
  const notice = !reorderNote ? stepNotice
    : stepNotice ? { ...stepNotice, color: stepNotice.color === "red" ? "red" : "orange", text: `${reorderNote} ${stepNotice.text}`, ...(stepNotice.segments ? { segments: [`${reorderNote} `, ...stepNotice.segments] } : {}) }
      : { color: "orange", text: reorderNote };

  // ---------------------------------------------------------------- fields (doc §6.5)
  const amendedFrom = amendedFromOf(mr, "mr");
  const jcNo = jobCardNoOf(mr) || "";
  const customer = customerOf(mr) || "";
  const sob = sobNumbersOf(mr) || "";
  const sourceReturn = connections?.docs?.purchaseReturn?.[0];
  const parentMr = mr?.parentRequisition && typeof mr.parentRequisition === "object" ? mr.parentRequisition : null;
  const SUPP_REASON = { wastage: "Wastage", other: "Extra requirement" };
  const PURPOSE_LABELS = { price_increase: "Price increase expected", bulk_discount: "Bulk discount", safety_stock: "Safety stock", long_lead_time: "Long lead time", reorder_level: "Reorder level", other: "Other" };
  const purpose = mr?.isReorder
    ? (sourceReturn
      ? <>Re-order for <Link as={RouterLink} to={viewUrlOf("purchaseReturn", sourceReturn._id)} textDecoration="underline">{sourceReturn.number}</Link></>
      : "Re-order")
    // Extra material for a Job Card that already has its main MR
    : mr?.mrType === "supplementary"
      ? <>Supplementary{parentMr ? <> to <Link as={RouterLink} to={`/admin/inventory/material-requisition/edit/${parentMr._id}`} textDecoration="underline">{parentMr.requisitionNo}</Link></> : ""} · {SUPP_REASON[mr.supplementaryReason?.category] || "Extra"}{mr.supplementaryReason?.text ? `: ${mr.supplementaryReason.text}` : ""}</>
      // Raised for a Sales Order before its Job Card (linked to the Job Card later), or bought in advance
      : mr?.origin === "sales_order" && !jobCardLinked
        ? `Sales Order ${mr.sobNo || ""} · waiting for its Job Card`
        : mr?.origin === "sales_order"
          ? `Raised for ${mr.sobNo || "the Sales Order"} before the Job Card`
          : jobCardLinked ? "" : `Advance purchase${mr?.purpose?.category ? ` · ${PURPOSE_LABELS[mr.purpose.category] || mr.purpose.category}${mr.purpose.text ? `: ${mr.purpose.text}` : ""}` : ""}`;

  // Owner 2026-11-21: the Department master's departments only
  const deptOptions = departments.map((d) => ({ value: d._id, label: d.name }));
  const savedDept = form.requestingDepartment;
  const deptLabel = mr?.department?.name || mr?.requestingDepartment || "";
  const deptOptionsWithSaved = savedDept && !deptOptions.some((o) => String(o.value) === String(savedDept))
    ? [{ value: savedDept, label: deptLabel || savedDept }, ...deptOptions]
    : deptOptions;

  const requestedByName = mr?.requestedBy?.name || mr?.createdBy?.name || "";
  const fieldMode = editable || onSubmitEditable ? "edit" : "read";
  const headerColumns = [
    [
      {
        name: "jobCard", label: "Job Card", editable: false,
        display: jcNo || jobCardLinked
          ? <Link as="button" type="button" onClick={openJobCard} textDecoration="underline" _hover={{ opacity: 0.8 }}>{jcNo || "Open Job Card"}</Link>
          : null,
      },
      { name: "purpose", label: "Purpose", editable: false, display: purpose || null },
      { name: "customer", label: "Customer", editable: false, value: customer },
      { name: "sob", label: "SOB No.", editable: false, value: sob },
    ],
    [
      {
        name: "requestingDepartment", label: "Department", required: true, editable, type: "select",
        value: form.requestingDepartment, display: deptLabel, placeholder: dropdownsLoading ? "Loading…" : "Select department",
        options: deptOptionsWithSaved.map((o) => ({ value: String(o.value), label: o.label })),
      },
      { name: "requestedBy", label: "Requested by", editable: false, value: requestedByName },
    ],
    [
      {
        name: "requiredDate", label: "Required by", required: true, editable: editable || onSubmitEditable, type: "date",
        value: form.requiredDate, display: formatDate(mr?.requiredDate || form.requiredDate), min: getTodayForInput(),
      },
      {
        name: "urgencyLevel", label: "Urgency", required: true, editable, type: "select",
        value: form.urgencyLevel, display: URGENCY[mr?.urgencyLevel || form.urgencyLevel]?.label, options: URGENCY_OPTIONS,
      },
      {
        name: "amendedFrom", label: "Amended from", editable: false,
        display: amendedFrom ? <Link as={RouterLink} to={docUrlOf("mr", amendedFrom.id)} textDecoration="underline">{amendedFrom.number}</Link> : null,
      },
    ],
  ];

  // The MR's own page shows the lines as asked (a substitute accepted later is folded back into its line);
  // Inventory › Review shows the saved lines as they are now
  const items = itemsEditable ? form.items : reviewMode ? mr?.items || form.items : mrItemsAsAsked(mr?.items || form.items);
  const remarksEditable = editable || onSubmitEditable;
  // Inventory › Review step 3: the approved lines (a whole approval has no line decisions: every line), and those on hold
  const isApprovedRow = isApprovedLine;
  const isHeldRow = isWaitingLine;
  const approvedRows = (mr?.items || []).filter(isApprovedLine);
  // A Job Card's MR is decided item by item as any MR, its quantities the Job Card's (owner 2026-11-11)
  const reviewProps = { editableIds: reviewIds, decisions: lineDecisions, onDecision: setLineDecision, errors: lineErrors, selected: ticked, onToggle: toggleTicked, fixedQty: false };
  // Step 3, Edit decisions: every line's editor starts from its decision as it stands; locked lines say why
  const editProps = editingDecisions && reviewIds.size > 0 ? { ...reviewProps, initial: initialDecisions, locks: decisionLocks } : null;
  const details = (
    <>
      <FieldSection>
        <FieldGrid mode={fieldMode} columns={headerColumns} errors={errors} onChange={change} />
      </FieldSection>
      {reviewMode ? (
        <>
          {/* Inventory › Review (user decision 2026-10-22), with Available / To RFQ on every step:
              1 Fill Form: the items as filled · 2 Review: Approve / Hold / Reject each line (pending) or the decisions
              taken · 3 Approved: the approved items only (Send for RFQ), and the items on hold to decide later */}
          <FieldSection label={bodyStep === 3 ? `Approved items (${approvedRows.length})` : `Items (${(items || []).length})`} id="mr-items">
            {canDecide && reviewIds.size > 0 && (
              <DecisionBar rows={decidableRows} selected={ticked} onSelect={setTicked} onApply={applyToTicked} decisions={lineDecisions} />
            )}
            <MrItemsGrid
              mode="read"
              items={items}
              plan={plan}
              mrId={id}
              showStock
              decisionColumn={bodyStep === 2}
              rowFilter={bodyStep === 3 ? isApprovedRow : null}
              rfqColumn={bodyStep === 3 ? { onSend: handleSendForRfq, onUndo: handleUndoSend, busyId: sendingLineId, canSend: maySend && editing, canUndo: reviewMode && can.approve && editing && !viewingPast } : null}
              review={bodyStep === 2 && canDecide && reviewIds.size > 0 ? reviewProps : bodyStep === 3 && editProps ? { ...editProps, noSelect: true } : null}
            />
          </FieldSection>
          {bodyStep === 3 && waitingLines.length > 0 && (
            <FieldSection label={`Waiting for your decision (${waitingLines.length})`} id="mr-held">
              {editProps && <DecisionBar rows={waitingLines} selected={ticked} onSelect={setTicked} onApply={applyToTicked} decisions={lineDecisions} />}
              <MrItemsGrid
                mode="read"
                items={items}
                plan={plan}
                mrId={id}
                showStock
                decisionColumn
                rowFilter={isHeldRow}
                review={editProps}
              />
            </FieldSection>
          )}
          {/* Rejected by the approver: listed on step 3 too, so Edit can approve one again (the approver changes his mind) */}
          {bodyStep === 3 && rejectedLines.length > 0 && (
            <FieldSection label={`Rejected items (${rejectedLines.length})`} id="mr-rejected-lines">
              <MrItemsGrid
                mode="read"
                items={items}
                plan={plan}
                mrId={id}
                showStock
                decisionColumn
                rowFilter={isRejectedLine}
                review={editProps ? { ...editProps, noSelect: true } : null}
              />
            </FieldSection>
          )}
        </>
      ) : !!mr?.approvedAt && rejectedTrailLines.length > 0 && bodyStep === 3 ? (
        // Third step: every item that was rejected, where it stands and its history (user decision 2026-10-23)
        <FieldSection label={`Rejected items (${rejectedTrailLines.length})`} id="mr-rejected">
          <MrRejectedItems lines={rejectedTrailLines} editing={partlyRejected && editing && !viewingPast} choices={rejectedChoices} onChoice={setRejectedChoice} />
        </FieldSection>
      ) : (
        <FieldSection label={`Items (${(items || []).length})`} id="mr-items">
          {/* Step 1 (Fill Form) read-only: the Create MR form's format, a tab per item type (user decision 2026-10-23) */}
          {!itemsEditable && bodyStep === 1 ? (
            <MrItemsTabs items={items} />
          ) : (
            <MrItemsGrid
              mode={itemsEditable ? "edit" : "read"}
              items={items}
              onChange={changeItems}
              errors={errors}
              errorLine={gridErrorLine(errors)}
              plan={null}
              mrId={id}
            />
          )}
        </FieldSection>
      )}
      <FieldSection label="Remarks" hidden={!remarksEditable && !mr?.remarks}>
        {remarksEditable ? (
          <Textarea
            value={form.remarks || ""}
            onChange={(e) => change("remarks", e.target.value)}
            placeholder="Notes or special instructions"
            rows={3}
            resize="vertical"
            data-field="remarks"
          />
        ) : (
          // Same light grey card as the detail fields
          <Box bg="gray.50" border="1px solid" borderColor="gray.100" borderRadius="md" px={3} py={2}>
            <Text fontSize="sm" fontWeight="medium" color="gray.800" whiteSpace="pre-wrap" overflowWrap="break-word">{mr?.remarks}</Text>
          </Box>
        )}
      </FieldSection>
      {/* Edit mode, draft: cancelling the MR, kept apart from the Save / Submit buttons at the top */}
      {!reviewMode && editing && !viewingPast && status === "draft" && can.cancel && (
        <Box px={4} pb={4}>
          <Link as="button" type="button" fontSize="sm" color="indicator.red.fg" textDecoration="underline" onClick={() => setCancelOpen(true)}>
            Cancel this MR
          </Link>
        </Box>
      )}
    </>
  );

  // Details only (the Connections tab was removed at the user's request, 2026-10-16); with one tab the tab bar is hidden
  const tabs = [
    { key: "details", label: "Details", content: details },
  ];

  // ---------------------------------------------------------------- side panel (doc §3.8)
  // Who and when only: the comments (approval, close reason) are in the Activity timeline, not repeated here
  const lastStepAt = mr ? Math.max(...[mr.createdAt, mr.submittedAt, mr.approvedAt, mr.rejectedAt, mr.cancelledAt, mr.closedAt]
    .filter(Boolean).map((d) => new Date(d).getTime())) : 0;
  const meta = mr ? [
    { key: "created", text: `Created by ${mr.createdBy?.name || mr.requestedBy?.name || "someone"}`, at: mr.createdAt },
    mr.submittedAt && { key: "submitted", text: `Submitted by ${mr.requestedBy?.name || "the requester"}`, at: mr.submittedAt },
    reviewMode && mr.approvedAt && { key: "approved", text: `Approved by ${mr.approvedBy?.name || "the approver"}`, at: mr.approvedAt },
    mr.rejectedAt && { key: "rejected", text: `Rejected by ${mr.rejectedBy?.name || "the approver"}`, at: mr.rejectedAt },
    mr.cancelledAt && { key: "cancelled", text: `Cancelled by ${mr.cancelledBy?.name || "someone"}`, at: mr.cancelledAt },
    reviewMode && mr.closedAt && { key: "closed", text: `Closed by ${mr.closedBy?.name || "someone"}`, at: mr.closedAt },
    // Only a real edit after the last step above (submitting or approving also moves updatedAt)
    mr.updatedAt && new Date(mr.updatedAt) - lastStepAt > 10000 && { key: "edited", text: "Last edited", at: mr.updatedAt },
  ].filter(Boolean) : [];
  const sidePanelShown = useBreakpointValue({ base: false, lg: true }, { ssr: false });

  // ---------------------------------------------------------------- render
  if (!mr) {
    const notFound = docQuery.query?.isError;
    return (
      notFound ? (
        <DocNotFound
          name="Material Requisition"
          error={docQuery.query.error}
          backTo={reviewMode ? "/admin/inventory/review" : BASE}
          backLabel={reviewMode ? "Back to Review" : "Back to Material Requisitions"}
        />
      ) : (
        <Center minH="240px" flexDirection="column" gap={3}>
          <Spinner size="md" color="fg.subtle" />
        </Center>
      )
    );
  }

  return (
    <>
      <DocPage
        // Inventory › Review in ERPNext's desk look (owner 2026-11-16: the Review page first; the MR page stays as it is)
        look={reviewMode ? "erp" : undefined}
        breadcrumbs={reviewMode ? [{ label: "Inventory" }, { label: "Review", to: "/admin/inventory/review" }] : undefined}
        docName={reviewMode ? reviewTitleOf(mr) : undefined}
        // The numbered step bar on top (owner 2026-11-16: "show the step bar 1, 2 …")
        steps={reviewMode ? (
          <Box px={{ base: 2, md: "36px" }} pt="15px">
            <StepBar stepView={stepView} docType="mr" currentStatus={status} steps={pageSteps.steps} doc={mr} showViewingLine={false} />
          </Box>
        ) : undefined}
        // The right panel on the Review too (owner 2026-12-22, in place of 2026-11-16's none)
        title={mr.requisitionNo}
        indicator={reviewMode
          ? <StatusIndicator docType="mr" doc={mr} indicator={dirty ? undefined : reviewIndicatorOf(mr)} dirty={dirty} size="md" />
          : <StatusIndicator docType="mr" doc={mr} indicator={mrPageIndicator(mr, { dirty })} size="md" />}
        primaryAction={primaryAction}
        secondaryAction={secondaryAction}
        extraActions={extraActions}
        actionsMenu={actionsMenu}
        groups={groups}
        menu={menu}
        busy={!!busyKey}
        notice={notice}
        stepBar={(
          <>
            <StepBar stepView={stepView} docType="mr" currentStatus={status} steps={pageSteps.steps} doc={mr} showViewingLine={false} />
            {/* No box under the steps (MR page and Review, user decision 2026-10-23): the page itself shows the step */}
          </>
        )}
        tabs={tabs}
        meta={meta}
        dirty={dirty}
        sideBelow={<><FlowConnections id={id} /><AttachmentsPanel docType="mr" docId={id} canEdit={can.update || can.create} isCancelled={status === "cancelled"} /></>}
        // Review: ERPNext's Comments box, then the MR's own Activity (its words: "changed Edit tape from Approved to On hold")
        activity={reviewMode ? (
          <>
            <DocTimeline docId={id} testId="mr-comments" commentsOnly />
            <ActivityFeed docType="mr" docId={id} queryKey={[...qk.inventory.mr.detail(id), "activity"]} />
          </>
        ) : (
          <ActivityFeed
            docType="mr"
            docId={id}
            queryKey={[...qk.inventory.mr.detail(id), "activity"]}
            hideTypes={sidePanelShown ? HIDDEN_WITH_SIDE_PANEL : undefined}
          />
        )}
      />

      <ReviewDecisionDialog
        decision={decision}
        requisitionNo={mr?.requisitionNo}
        isLoading={busyKey === "decision"}
        summary={["lines", "release"].includes(decision) ? decisionSummary(decidableRows, lineDecisions) : ""}
        onConfirm={handleLineDecision}
        onClose={() => busyKey !== "decision" && setDecision(null)}
      />

      <ReasonDialog
        isOpen={cancelOpen}
        title={`Cancel ${mr?.requisitionNo || "this MR"}?`}
        prompt="This cannot be undone. Linked documents that are still open must be cancelled first."
        placeholder="Reason"
        confirmLabel="Cancel document"
        closeLabel="Keep"
        colorScheme="red"
        minLength={5}
        isLoading={busyKey === "cancel"}
        onConfirm={handleCancel}
        onClose={() => setCancelOpen(false)}
      />

      {confirmDialog}
      <JobCardDetailsPopup isOpen={!!jobCardPopupId} onClose={() => setJobCardPopupId(null)} jobCardId={jobCardPopupId} />
    </>
  );
}

/** The MR's title as ERPNext's sidebar shows a Material Request's ("Purchase Request for X, Y"): its first items */
const reviewTitleOf = (mr) => {
  const names = [...new Set((mr?.items || []).map((l) => l.itemName || l.paperType).filter(Boolean))];
  if (!names.length) return mr?.requisitionNo;
  return `Request for ${names.slice(0, 2).join(", ")}${names.length > 2 ? ` and ${names.length - 2} more` : ""}`;
};

// With the side panel on screen, Activity leaves out what it already shows
const HIDDEN_WITH_SIDE_PANEL = ["created", "edited"];
