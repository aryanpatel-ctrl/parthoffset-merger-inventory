import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FiUserPlus } from "react-icons/fi";
import { Link as RouterLink, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  AlertDialog, AlertDialogBody, AlertDialogContent, AlertDialogFooter, AlertDialogHeader, AlertDialogOverlay,
  Box, Button, Center, Flex, FormControl, FormLabel, Input, Link, Spinner, Table, Tbody, Td, Text, Th, Thead, Tr, VStack,
} from "@chakra-ui/react";
import { qk, useFormDocQuery, useDocActions, useInvalidate, getErrorMessage } from "../../../api/query";
import { formatDateForInput } from "../../../utils/dateHelpers";
import { inStockWords } from "../../../shared/doc/format";
import { vendorRFQService, quotationReviewService, inventorySettingsService } from "../../../api/services/inventoryModule.service";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import {
  DocPage, StatusIndicator, FieldSection, FieldGrid, ItemsGrid, ConnectionsPanel, ActivityFeed,
  formatDate, formatDateTime, formatNumber, formatQty, plural,
} from "../../../shared/doc";
import { ReasonDialog, StepBar, SupplierResponsesPanel, QuoteComparisonTable, QuoteEntryModal, SendRfqDialog, RfqFallbackPanel } from "../components";
import { openAwardsText } from "../components/RfqFallbackPanel";
import AddRfqSupplierDialog from "../components/AddRfqSupplierDialog";
import useStepView from "../hooks/useStepView";
import useInventoryEnums from "../hooks/useInventoryEnums";
import { reachedStepOf, rfqPageStepsOf, rfqUsesReview } from "../utils/stepView.js";
import { docUrlOf, viewUrlOf, poLabelOf, RFQ_OPEN_STATUSES } from "../utils/docLifecycle";
import { requestedSpec, responseOf, responseSummaryText, isQuoteExpired, formatMoney, partyNameOf, awardFigures, awardText } from "../utils/quoteCompare.js";
import AttachmentsPanel from "../components/AttachmentsPanel";
import { CS_STATUS_LABEL, rfqReviewOf, isRfqLockedByReview, isRfqSentForReview } from "../utils/quotationReview.js";
import DocTimeline from "../../../shared/doc/DocTimeline";

const BASE = "/admin/inventory/vendor-rfq";
const OPEN = RFQ_OPEN_STATUSES;
const nameOf = (u) => (u && typeof u === "object" ? u.name || u.userName || u.email : "") || "";
const idOf = (v) => (v && typeof v === "object" ? v._id : v) || null;
const earliest = (list, field) => list.map((e) => e[field]).filter(Boolean).sort((a, b) => new Date(a) - new Date(b))[0] || null;
const latest = (list, field) => list.map((e) => e[field]).filter(Boolean).sort((a, b) => new Date(b) - new Date(a))[0] || null;
// N days from today, as a local (India) day
const inDays = (n) => formatDateForInput(new Date(Date.now() + n * 864e5));
/** Notice line (UI standard §3.2): where the RFQ stands and what is expected next */
/** Closed with nothing awarded and never sent for PO: its award was released (same rule as vendorRFQ.service isReleased) */
const isReleasedRfq = (rfq) => rfq?.rfqStatus === "closed" && !(rfq.awards || []).length && !rfq.purchaseOrderGenerated;
const rfqNotice = (rfq, ctx) => {
  const notice = baseRfqNotice(rfq, ctx);
  // In Quotation Review (user decision 2026-10-25): which CS holds the RFQ and where it stands, with its link
  const cs = ctx.reviewOn ? rfqReviewOf(rfq) : null;
  if (!rfq || !cs || cs.status === "cancelled" || rfq.rfqStatus === "cancelled") return notice;
  const label = CS_STATUS_LABEL[cs.status] || cs.status;
  // Released after a failed PO (its review is pending again): what the base notice says, with the review's link
  const released = isReleasedRfq(rfq) && cs.status === "pending_review";
  // Handed to the review (user decision 2026-10-25): the RFQ's work ends here; selecting the supplier and the PO are
  // the review's and are not described on the RFQ
  if (!released && ctx.viaReview && isRfqSentForReview(rfq)) {
    const when = cs.sentAt ? ` on ${formatDate(cs.sentAt)}` : "";
    const who = nameOf(cs.sentBy) ? ` by ${nameOf(cs.sentBy)}` : "";
    const tail = cs.status === "sent_for_po" ? "The RFQ's work is done: the rest is on Quotation Review." : "The reviewer takes it from there; quotes and suppliers cannot change here meanwhile.";
    return { color: "green", segments: ["Sent for Quotation Review: ", { label: cs.csNumber || "Quotation Review", to: docUrlOf("quotationReview", cs._id) }, `${when}${who}. ${tail}`] };
  }
  const tail = released ? notice?.text || "" : {
    pending_review: "The reviewer compares the quotes and selects the supplier there; quotes and suppliers cannot change here meanwhile.",
    selected: "The reviewer sends the selection for PO there; quotes and suppliers cannot change here meanwhile.",
    returned: "The reviewer sent it back: change the quotes or suppliers (Responses), then Send for Quotation Review again (Compare).",
    sent_for_po: notice?.text || "",
  }[cs.status] || "";
  return {
    color: released ? "orange" : cs.status === "returned" ? "yellow" : cs.status === "sent_for_po" ? notice?.color || "green" : "blue",
    segments: ["In Quotation Review: ", { label: cs.csNumber || "Quotation Review", to: docUrlOf("quotationReview", cs._id) }, ` (${label}).${tail ? ` ${tail}` : ""}`],
  };
};
const baseRfqNotice = (rfq, { active, counts, pos, openAwards, needsDecision, canApprove, reorderMrs = [], reviewOn = false, openText = null }) => {
  if (!rfq) return null;
  const s = rfq.rfqStatus;
  const by = (u) => (nameOf(u) ? ` by ${nameOf(u)}` : "");
  if (s === "cancelled") return { color: "red", text: `Cancelled${by(rfq.cancelledBy)}${rfq.cancelledAt ? ` on ${formatDate(rfq.cancelledAt)}` : ""}${rfq.cancelReason ? `: ${rfq.cancelReason}` : ""}.` };
  if (s === "draft") return { color: "blue", text: `Draft with ${plural(active.length, "supplier")}. Click Edit, then Send to suppliers.` };
  if (s === "po_generated") {
    // Lineage: part of it was cut by a debit note and is bought again through a re-order MR (its own RFQ)
    const reorders = reorderMrs.length ? ` Part of it was cut by a debit note and is bought again through re-order ${reorderMrs.map((m) => m.requisitionNo).join(", ")}.` : "";
    // Send for PO makes draft POs without a number; the buyer submits them on the PO page (the number comes then)
    const drafts = pos.filter((p) => !p.poNumber).length;
    const numbered = pos.map((p) => p.poNumber).filter(Boolean);
    const where = drafts ? `${drafts > 1 ? `${drafts} draft purchase orders wait` : "The draft purchase order waits"} in Purchase Orders for the buyer to check and send to the supplier` : `Sent to the supplier as ${numbered.join(", ")}`;
    const sentOn = earliest(pos, "createdAt");
    return { color: "green", text: `Sent for PO${sentOn ? ` on ${formatDate(sentOn)}` : ""}. ${where} (see Sent for PO).${drafts && numbered.length ? ` Sent: ${numbered.join(", ")}.` : ""}${reorders}` };
  }
  if (s === "closed") {
    if (isReleasedRfq(rfq)) return { color: "orange", text: `Released: choose another supplier or cancel. The award was released to a new RFQ after its purchase order was cancelled; ${reviewOn ? "the reviewer selects another quotation on Quotation Review, or the RFQ is cancelled from the RFQ list" : canApprove ? "select another quotation on Compare (Edit), or cancel this RFQ from the RFQ list" : "someone with the right to select chooses another supplier, or cancels this RFQ"}.` };
    if (needsDecision) return { color: "orange", text: `${openText || "Part of the awarded quantity is not ordered"}. ${reviewOn ? "The reviewer gives it to another supplier or releases it to a new RFQ on Quotation Review." : "Give it to another supplier on this RFQ or release it to a new RFQ."}` };
    const names = [...new Set(openAwards.map(partyNameOf).filter(Boolean))];
    const who = names.length ? names.join(", ") : rfq.selectedSupplier?.supplierName || "a supplier";
    return { color: "blue", text: `Supplier selected: ${who}${rfq.selectedAt ? ` on ${formatDate(rfq.selectedAt)}` : ""}. ${reviewOn ? "Waiting to be sent for PO on Quotation Review." : canApprove ? "Click Edit, then Send for PO." : "Waiting to be sent for PO."}` };
  }
  const sentOn = earliest(active, "sentAt");
  const deadline = rfq.validUntil ? new Date(rfq.validUntil) : null;
  const passed = deadline && deadline < new Date();
  const tally = `${plural(counts.quoted, "quote")} in${counts.declined ? `, ${counts.declined} declined` : ""}${counts.pending ? `, ${counts.pending} awaited` : ""}`;
  if (s === "all_received" || (!counts.pending && counts.quoted)) return { color: "blue", text: reviewOn ? `All answers are in (${tally}). Compare the quotes, then Send for Quotation Review: the reviewer selects the supplier.` : `All answers are in (${tally}). Compare the quotes and select a supplier (Edit).` };
  if (passed) return { color: "orange", text: `Quote deadline passed on ${formatDate(rfq.validUntil)}; ${tally}. Compare what came in, remind the suppliers or extend the deadline.` };
  return { color: "orange", text: `Sent to ${plural(active.length, "supplier")}${sentOn ? ` on ${formatDate(sentOn)}` : ""}; ${tally}; quotes due by ${formatDateTime(rfq.validUntil)}.` };
};

/**
 * Vendor RFQ document page (UI standard §3): /admin/inventory/vendor-rfq/:id. One URL per RFQ; a draft opens
 * the classic form with "Edit". Suppliers answer on their links or staff record quotes here; the Quotes tab
 * compares and awards; "Send for PO" makes one draft PO (no number until submitted) per awarded supplier.
 */
export default function VendorRFQDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { showSuccess, showError, showWarning } = useCustomToast();
  const { labelOf } = useInventoryEnums();
  const invalidate = useInvalidate();

  const can = {
    update: hasPermission("vendorRFQ_update"),
    approve: hasPermission("vendorRFQ_approve"),
    delete: hasPermission("vendorRFQ_delete"),
  };

  // ---------------------------------------------------------------- data
  const docQuery = useFormDocQuery({
    entity: qk.inventory.rfq, id, fetchFn: vendorRFQService.getById, onError: () => {},
    // The RFQ's emails / WhatsApp go out in the background after Send: refreshed every 2 s until none is "sending"
    refreshWhile: (doc) => ((doc.suppliers || []).some((e) => e.emailStatus === "sending" || e.waStatus === "sending") ? 2000 : false),
  });
  const rfq = docQuery.data || null;
  // Quotation Review (user decision 2026-10-25): with it on (the default) the buyer only compares on step 4 and sends
  // the quotes for review; a reviewer selects and sends for PO on the review. Off (small teams): select here as before
  const approvalRules = useQuery({
    queryKey: ["inventory", "settings", "approval-rules"],
    queryFn: async ({ signal }) => (await inventorySettingsService.getApprovalRules({ signal }))?.data ?? null,
    staleTime: 60 * 1000,
    retry: false,
    meta: { silent: true },
  });
  const reviewOn = typeof rfq?.reviewRequired === "boolean" ? rfq.reviewRequired : approvalRules.data?.quotationReviewRequired !== false;
  // This RFQ goes (went) through the review: its last step is "Sent for Quotation Review" and it shows no PO (an RFQ
  // selected / ordered on its own page before keeps "Sent for PO")
  const viaReview = rfqUsesReview(rfq, reviewOn);
  const review = reviewOn ? rfqReviewOf(rfq) : null;
  // Held by its review (pending review / supplier selected): the server refuses quote and supplier changes
  const reviewLocked = reviewOn && isRfqLockedByReview(rfq);
  const lockedWhy = reviewLocked ? `In Quotation Review (${review.csNumber}, ${(CS_STATUS_LABEL[review.status] || "").toLowerCase()}): quotes and suppliers cannot change until the reviewer sends it back` : "";
  const status = rfq?.rfqStatus || "draft";
  const isOpen = OPEN.includes(status);

  const active = useMemo(() => (rfq?.suppliers || []).filter((s) => responseOf(s) !== "withdrawn"), [rfq]);
  const counts = useMemo(() => active.reduce((acc, s) => ({ ...acc, [responseOf(s)]: (acc[responseOf(s)] || 0) + 1 }), { quoted: 0, declined: 0, pending: 0 }), [active]);
  const quotes = useMemo(() => (rfq?.suppliers || []).filter((s) => s.quoteReceived && s.quoteId && typeof s.quoteId === "object").map((s) => ({ ...s.quoteId, supplier: s.supplier })), [rfq]);
  // One PO per awarded supplier (#13); older RFQs have only purchaseOrder
  const pos = useMemo(() => (rfq?.purchaseOrders?.length ? rfq.purchaseOrders : [rfq?.purchaseOrder]).filter((p) => p && typeof p === "object"), [rfq]);
  const mrs = useMemo(() => {
    const list = (rfq?.materialRequisitions?.length ? rfq.materialRequisitions : [rfq?.materialRequisition]).filter(Boolean);
    return list.map((m) => (typeof m === "object" ? m : { _id: m }));
  }, [rfq]);
  // Awards without a PO yet, and the ones that need a decision (#16 / #22: released, re-awarded, expired, left over)
  const openAwards = useMemo(() => (rfq?.awards || []).filter((a) => !a.purchaseOrder), [rfq]);
  const fallbackRfq = useMemo(() => {
    if (!rfq) return null;
    const needs = (a) => !a.purchaseOrder && (a.releasedFrom || a.replacesPurchaseOrder || isQuoteExpired(a.quote?.validUntil) || rfq.purchaseOrderGenerated);
    const awards = (rfq.awards || []).filter((a) => a.purchaseOrder || needs(a));
    return awards.some(needs) ? { ...rfq, awards } : null;
  }, [rfq]);
  const hasWinner = !!(rfq?.selectedQuote || rfq?.selectedSupplier || (rfq?.awards || []).length) || ["closed", "po_generated", "cancelled"].includes(status);
  // Released (vendorRFQ.service isReleased): the only award was dropped after its PO was cancelled; nothing is awarded
  // now. Another supplier may still be selected here (not the one whose award was withdrawn), or the RFQ cancelled
  const released = isReleasedRfq(rfq);


  // Re-order MRs this RFQ's lines were handed to by a debit note (shown on the notice: lineage)
  const reorderMrs = (rfq?.materialRequisitions || []).filter((m) => m && typeof m === "object" && m.isReorder);
  // Draft (what the form saved) → Send → Responses → Compare (user decision 2026-10-23)
  const pageSteps = rfqPageStepsOf(rfq, { reviewOn });
  const stepView = useStepView({
    currentStep: pageSteps.currentStep,
    maxStep: pageSteps.maxStep,
    reachedStep: reachedStepOf("rfq", rfq),
    isCancelled: status === "cancelled",
    isCreate: false,
    loaded: !!rfq,
    isDirty: false,
  });

  // The step whose data the page shows (the one clicked, else the current one); view mode first, Edit for its actions
  const bodyStep = stepView.viewStep || (stepView.currentStep === 0 ? Math.max(1, Math.min(stepView.reachedStep || 1, 5)) : Math.min(stepView.currentStep, 5));
  const [editing, setEditing] = useState(false);
  useEffect(() => setEditing(false), [id, bodyStep]);

  // ---------------------------------------------------------------- actions
  const act = useDocActions(qk.inventory.rfq, id, "rfq");
  const [busyKey, setBusyKey] = useState(null);
  const [dialog, setDialog] = useState(null); // "delete" | "undoSelection" | "deadline" | "extend"
  const [dialogDate, setDialogDate] = useState("");
  const [dialogQuote, setDialogQuote] = useState(null);
  const [sendOpen, setSendOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [emailStatus, setEmailStatus] = useState(undefined); // undefined = not read yet
  // How the RFQ can reach a new supplier (email / WhatsApp set up): read when Add supplier is clicked; the dialog
  // opens once it is known (it picks the default channel from it)
  useEffect(() => {
    if (!addOpen || emailStatus !== undefined) return;
    vendorRFQService.getEmailStatus().then((res) => setEmailStatus(res?.data || null)).catch(() => setEmailStatus(null));
  }, [addOpen, emailStatus]);
  const [quoteFor, setQuoteFor] = useState(null); // { supplier, quote }
  const [pickSupplier, setPickSupplier] = useState(false);
  const [poConfirm, setPoConfirm] = useState(false);
  const pickBackRef = useRef();
  const poBackRef = useRef();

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
  const closeDialog = () => { setDialog(null); setDialogQuote(null); setDialogDate(""); };
  const openDialog = (key, date = "", quote = null) => { setDialog(key); setDialogDate(date); setDialogQuote(quote); };

  const send = (sendVia) => run("send", () => act(vendorRFQService.send, id, { sendVia }), {
    done: (r) => {
      if (r?.data?.emailSummary?.failed) showWarning("RFQ sent", r.message);
      else showSuccess("RFQ sent", r?.message || "RFQ sent to the suppliers");
      setSendOpen(false);
    },
  }).catch(toastError("Could not send"));
  const undoSelection = (reason) => run("undo", () => act(vendorRFQService.undoSelection, id, { reason }), { success: ["Selection undone", "Compare the quotes and select again"], done: () => { closeDialog(); setEditing(false); } });
  const remove = () => run("delete", () => act(vendorRFQService.delete, id), { success: ["Deleted", `${rfq?.rfqNumber} was deleted`], done: () => { closeDialog(); navigate(BASE); } });
  // Saved, but with something to know (e.g. the quotation is already past its validity: it cannot be awarded yet)
  const savedQuote = (r, title, text) => (r?.data?.warning ? showWarning(title, r.data.warning) : showSuccess(title, text));
  const saveQuote = async (quoteData) => {
    const editing = quoteFor?.quote;
    try {
      if (editing?._id) {
        const revision = Number.isInteger(editing.revision) ? { revision: editing.revision } : {};
        await run("quote", () => act(vendorRFQService.updateQuote, editing._id, { ...quoteData, ...revision }), {
          done: (r) => savedQuote(r, "Quote updated", `${editing.quoteNumber || "The quotation"} was updated`),
        });
      } else {
        await run("quote", () => act(vendorRFQService.recordQuote, id, quoteData), {
          done: (r) => savedQuote(r, "Quote recorded", `Quotation of ${quoteFor?.supplier?.supplierName || "the supplier"} recorded`),
        });
      }
      setQuoteFor(null);
    } catch (error) {
      toastError("Could not save the quote")(error);
    }
  };
  const selectQuote = (quoteId, selectionReason = "") => run("select", () => act(vendorRFQService.selectQuote, id, { quoteId, selectionReason }), { success: ["Supplier selected", "Send for PO next"] }).catch(toastError("Could not select"));
  const awardSplit = (awards, selectionReason = "") => run("select", () => act(vendorRFQService.selectQuote, id, { awards, selectionReason }), {
    success: () => { const n = new Set(awards.map((a) => String(a.quoteId))).size; return ["Award saved", n > 1 ? `Split between ${n} suppliers; send for PO next` : "Send for PO next"]; },
  }).catch(toastError("Could not save the award"));
  // Quotation validity (#12): ask the supplier to extend, record a confirmed extension (Reopen for revision removed 2026-10-23)
  // Remove a recorded quotation (wrong figures): the supplier is back to "waiting for quote" (user decision 2026-10-24)
  const removeQuote = (reason) => run("removeQuote", () => act(vendorRFQService.removeQuote, id, dialogQuote._id, { reason }), { success: ["Quotation removed", `${dialogQuote?.quoteNumber} was removed; the supplier is waiting for a quote again`], done: closeDialog });
  const quoteAction = (action, quote) => {
    if (action === "request_extension") return run("extension", () => act(vendorRFQService.requestExtension, id, quote._id, {}), { success: (r) => ["Sent", r?.message || "Extension request emailed to the supplier"] }).catch(toastError("Could not send"));
    return openDialog(action, inDays(14), quote);
  };
  const confirmQuoteDialog = async (reason) => {
    if (!dialogDate) throw new Error("Choose the new validity date");
    await run("extend", () => act(vendorRFQService.extendQuote, id, dialogQuote._id, { validUntil: new Date(dialogDate).toISOString(), note: reason }), { success: ["Extended", `${dialogQuote.quoteNumber} is now valid until ${formatDate(dialogDate)}`], done: closeDialog });
  };
  // Awarded lines where the supplier offers another spec: Create PO accepts them on the MR as substitutes
  const awardedQuoteIds = new Set(openAwards.map((a) => String(idOf(a.quote))));
  const alternates = quotes.filter((q) => awardedQuoteIds.has(String(q._id)))
    .flatMap((q) => (q.items || []).filter((line, i) => line.hasAlternateSpec && line.isAvailable !== false && Number(line.quotedQty) > 0 && openAwards.some((a) => String(idOf(a.quote)) === String(q._id) && a.rfqItemIndex === (line.rfqItemIndex ?? i))));
  const generatePo = () => run("po", () => act(vendorRFQService.generatePO, id, alternates.length ? { acceptSubstitutes: true } : undefined), {
    // Stays on the RFQ (like Send for RFQ on Review): the draft PO waits in Purchase Orders, without a number
    done: (r) => {
      setPoConfirm(false);
      setEditing(false);
      const skipped = r?.data?.skipped || [];
      const made = r?.data?.purchaseOrders || [];
      if (skipped.length) {
        showWarning("Quotation expired", `${skipped.map((q) => `${q.quoteNumber} (${q.supplier}) expired on ${formatDate(q.validUntil)}`).join("; ")}. No PO for it: ask the supplier to extend, reopen it for revision, or give the quantity to another supplier.`);
      }
      if (made.length) showSuccess("Sent for PO", r?.message || `${made.length > 1 ? `${made.length} draft purchase orders wait` : "The draft purchase order waits"} in Purchase Orders`);
    },
  }).catch(toastError("Could not send for PO"));

  const sendForReview = (remarks) => run("review", () => act(quotationReviewService.sendFromRfq, id, remarks ? { remarks } : {}), {
    done: (r) => {
      closeDialog();
      setEditing(false);
      showSuccess("Sent for Quotation Review", `${r?.data?.csNumber || "The quotation review"} waits for a reviewer to select the supplier`);
    },
  });

  // ---------------------------------------------------------------- head
  const pendingEntries = active.filter((s) => responseOf(s) === "pending");
  const canRecordQuote = isOpen && can.update && pendingEntries.length > 0 && !reviewLocked;
  // A quantity released from a failed PO is re-awarded (or released to a new RFQ) first: never ordered again from that supplier
  const canCreatePo = !reviewOn && status === "closed" && can.approve && openAwards.some((a) => !a.releasedFrom) && !rfq?.purchaseOrderGenerated;
  // Undo selection: a supplier is selected and no PO was ever made from the RFQ (same rule as the server)
  const canUndoSelection = !reviewOn && status === "closed" && !released && can.approve && !pos.length && !rfq?.purchaseOrderGenerated && !(rfq?.awards || []).some((x) => x.purchaseOrder || x.releasedFrom || x.replacesPurchaseOrder);

  // One button set per step, nothing in a menu (user decision 2026-10-23): view mode only Edit; edit mode Cancel and
  // the step's main button. Delete draft is a red link at the bottom (edit mode); Cancel RFQ is on the RFQ list only
  let primaryAction = null;
  const extraActions = [];
  const isDraft = status === "draft";
  const quoteActionsOpen = can.update && ["partially_received", "all_received", "closed"].includes(status) && !reviewLocked;
  // With Quotation Review the reviewer selects on the review: Compare here is view-only
  const isSelectable = !reviewOn && can.approve && (released || (!hasWinner && ["all_received", "partially_received"].includes(status)));
  // Quotations can be removed until a supplier is selected (the server's rule)
  const canRemoveQuote = can.update && !hasWinner && ["sent", "partially_received", "all_received"].includes(status) && !reviewLocked;
  // Until a supplier is selected, a missed supplier can still be added and sent the RFQ (user decision 2026-10-23)
  const canAddSupplier = isOpen && !hasWinner && can.update && !reviewLocked;
  // Send for Quotation Review (step 4): quotes are in, nothing selected, not already held by a review
  const canSendForReview = reviewOn && can.update && !reviewLocked && !hasWinner && ["partially_received", "all_received"].includes(status) && quotes.length > 0;
  const stepCanAct = {
    1: isDraft && can.update,
    2: (isDraft && can.update) || canAddSupplier,
    3: isOpen && can.update && !reviewLocked,
    4: !reviewOn && (isSelectable || canCreatePo || (status === "closed" && !!fallbackRfq && can.approve) || quoteActionsOpen || canRecordQuote),
  }[bodyStep] || false;
  // Edit is always shown (user decision 2026-10-23: it must never vanish); greyed out with the reason on a step where
  // nothing can be done
  const whyNoEdit = !rfq ? "" : status === "cancelled" ? "This RFQ was cancelled"
    : viaReview && isRfqSentForReview(rfq) ? `Sent for Quotation Review: it continues on ${rfqReviewOf(rfq)?.csNumber || "Quotation Review"}`
    : status === "po_generated" ? "Sent for PO: each PO is checked and sent on its own page (open it from Sent for PO)"
      : bodyStep === 1 && !isDraft ? "Already sent: the draft can no longer be changed"
        : lockedWhy && [2, 3].includes(bodyStep) ? lockedWhy
        : bodyStep === 2 && hasWinner ? "A supplier is selected: no more suppliers can be added"
        : bodyStep === 3 && !isOpen ? "Responses are closed: a supplier is selected"
          : !can.update && !can.approve ? "You cannot change RFQs"
            : "Nothing to do on this step";
  // ?edit=1 (the RFQ list's pencil): open in edit mode when the step allows it, then drop it
  const [searchParams, setSearchParams] = useSearchParams();
  const wantsEdit = searchParams.get("edit") === "1";
  useEffect(() => {
    if (!wantsEdit || !rfq) return;
    if (stepCanAct) setEditing(true);
    setSearchParams((prev) => { const next = new URLSearchParams(prev); next.delete("edit"); return next; }, { replace: true });
  }, [wantsEdit, rfq, bodyStep]); // eslint-disable-line react-hooks/exhaustive-deps
  // Step 4 with Quotation Review: view-only; its one action is Send for Quotation Review (greyed out with the reason)
  // (someone who cannot change RFQs at all sees the greyed-out Edit, as on every other step)
  const reviewStep = reviewOn && bodyStep === 4 && !!rfq && !["cancelled", "po_generated"].includes(status) && can.update;
  if (reviewStep) {
    const whyNoReview = lockedWhy || (hasWinner ? "A supplier is selected on Quotation Review" : !quotes.length ? "No quotes yet" : "Nothing to send for review");
    primaryAction = canSendForReview
      ? { label: "Send for Quotation Review", onClick: () => openDialog("sendForReview"), shortcut: "mod+s" }
      : { label: "Send for Quotation Review", onClick: () => {}, isDisabled: true, tooltip: whyNoReview };
    // The first quote moves the RFQ to Compare: the other suppliers' quotes are still recorded from here (a Responses
    // action, as before the review existed); nothing on Compare selects
    if (canRecordQuote && !hasWinner) extraActions.push({ label: "Record quote…", onClick: () => (pendingEntries.length === 1 ? setQuoteFor({ supplier: pendingEntries[0].supplier, quote: null }) : setPickSupplier(true)) });
  } else if (rfq && !stepCanAct) {
    primaryAction = { label: "Edit", onClick: () => {}, isDisabled: true, tooltip: whyNoEdit };
  }
  if (rfq && stepCanAct) {
    if (!editing) {
      // Step 1 (the draft): Edit opens the draft's edit page at once, no in-between "Edit draft" click (user request
      // 2026-10-25); the other steps' Edit shows that step's own actions on the page
      primaryAction = bodyStep === 1
        ? { label: "Edit", onClick: () => navigate(`${BASE}/edit/${id}`), shortcut: "mod+e" }
        : { label: "Edit", onClick: () => setEditing(true), shortcut: "mod+e" };
    } else {
      extraActions.push({ label: "Cancel", onClick: () => setEditing(false) });
      if (bodyStep === 1) primaryAction = { label: "Edit draft", onClick: () => navigate(`${BASE}/edit/${id}`) };
      // A sent RFQ: Add supplier sits next to the "Sent to" list (user request 2026-10-23), not in the header
      if (bodyStep === 2 && isDraft) primaryAction = { label: "Send to suppliers…", onClick: () => setSendOpen(true), shortcut: "mod+s" };
      const recordQuote = { label: "Record quote…", onClick: () => (pendingEntries.length === 1 ? setQuoteFor({ supplier: pendingEntries[0].supplier, quote: null }) : setPickSupplier(true)), shortcut: "mod+s" };
      if (bodyStep === 3 && canRecordQuote) primaryAction = recordQuote;
      if (bodyStep === 4 && canCreatePo) primaryAction = { label: "Send for PO", onClick: () => setPoConfirm(true), shortcut: "mod+s" };
      // The first quote moves the RFQ to Compare: the other suppliers' quotes are recorded from here as well
      else if (bodyStep === 4 && canRecordQuote && !hasWinner) primaryAction = recordQuote;
    }
  }

  const notice = rfqNotice(rfq, { active, counts, pos, openAwards, needsDecision: !!fallbackRfq, openText: openAwardsText(fallbackRfq), canApprove: can.approve, reorderMrs, reviewOn, viaReview });

  // ---------------------------------------------------------------- fields
  const link = (to, label) => <Link as={RouterLink} to={to} textDecoration="underline">{label}</Link>;
  const mrLinks = mrs.length ? (
    <Flex gap={2} wrap="wrap">{mrs.map((m) => <Box key={m._id}>{link(viewUrlOf("mr", m._id), m.requisitionNo || "Open")}</Box>)}</Flex>
  ) : null;
  // Names as at each step (the server sends supplierName from the document's own copy; older ones: the master's)
  const awardNames = [...new Set((rfq?.awards || []).map(partyNameOf).filter(Boolean))];
  const headerColumns = rfq ? [
    [
      { name: "materialRequisitions", label: mrs.length > 1 ? "Material Requisitions" : "Material Requisition", display: mrLinks },
      { name: "rfqDate", label: "RFQ date", value: formatDate(rfq.rfqDate) },
      { name: "validUntil", label: "Quotes due by", value: formatDateTime(rfq.validUntil) },
      { name: "expectedDeliveryDate", label: "Expected delivery", value: formatDate(rfq.expectedDeliveryDate) },
    ],
    [
      { name: "paymentTerms", label: "Payment terms", value: labelOf("paymentTerms", rfq.paymentTerms) },
      { name: "deliveryTerms", label: "Delivery terms", value: rfq.deliveryTerms },
      { name: "quotationValidity", label: "Quotation must stay valid", value: rfq.quotationValidity ? `${rfq.quotationValidity} days` : "" },
      { name: "suppliers", label: "Suppliers", value: status === "draft" ? active.map(partyNameOf).filter(Boolean).join(", ") : "" },
    ],
    [
      { name: "selectedSupplier", label: awardNames.length > 1 ? "Awarded to" : "Selected supplier", value: awardNames.length ? awardNames.join(", ") : rfq.selectedSupplier?.supplierName },
      { name: "selectionReason", label: "Why this supplier", value: rfq.selectionReason },
      { name: "specialInstructions", label: "Special instructions", value: rfq.specialInstructions, type: "textarea" },
      { name: "remarks", label: "Remarks", value: rfq.remarks, type: "textarea" },
    ],
  ] : [];

  const mrNo = (mrId) => mrs.find((m) => String(m._id) === String(idOf(mrId)))?.requisitionNo || "MR";
  const items = rfq?.items || [];
  const itemColumns = [
    { key: "item", label: "Item", render: (l) => (
      <Box>
        <Text fontSize="sm" color="fg.default">{l.itemName}</Text>
        <Text fontSize="xs" color="fg.subtle">{[labelOf("itemTypes", l.itemType), requestedSpec(l), l.hsnCode ? `HSN ${l.hsnCode}` : ""].filter(Boolean).join(" · ")}</Text>
        {l.sources?.length > 0 && <Text fontSize="xs" color="fg.subtle">{l.sources.map((src) => `${mrNo(src.materialRequisition)}: ${formatNumber(src.quantity)}`).join(" · ")}</Text>}
      </Box>
    ) },
    { key: "quantity", label: "Qty", align: "right", render: (l) => (
      <Box>
        <Text fontSize="sm">{formatQty(l.quantity, l.unit)}</Text>
        {inStockWords(l) && <Text fontSize="xs" color="fg.subtle" whiteSpace="nowrap" data-testid="rfq-line-stock">{inStockWords(l)}</Text>}
      </Box>
    ) },
    { key: "deliveryLocation", label: "Deliver to", render: (l) => l.deliveryLocation || "—" },
    { key: "remarks", label: "Remarks", render: (l) => l.remarks || "—" },
  ];

  // ---------------------------------------------------------------- step bodies (each shows only its own data)
  const sentRows = (rfq?.suppliers || []);
  const SENT_VIA = { email: "Email", whatsapp: "WhatsApp", both: "Email + WhatsApp", manual: "Sent by the buyer" };
  const stepBody = rfq && ({
    // 1 Draft: what the Create RFQ form saved
    1: (
      <>
        <FieldSection>
          <FieldGrid mode="read" columns={headerColumns} />
        </FieldSection>
        <FieldSection label={`Items (${items.length})`} id="rfq-items">
          <ItemsGrid mode="read" columns={itemColumns} rows={items} emptyText="No lines" />
        </FieldSection>
        <FieldSection label={`Suppliers asked (${sentRows.length})`}>
          <Text fontSize="sm">{sentRows.map(partyNameOf).filter(Boolean).join(", ") || "—"}</Text>
        </FieldSection>
      </>
    ),
    // 2 Send: who it goes to; once sent, how and when each was sent
    2: (
      <FieldSection id="rfq-send">
        <Flex align="center" justify="space-between" gap={3} mb={2}>
          <Text as="h2" fontSize="md" fontWeight="medium" color="fg.default">{isDraft ? `To send to (${active.length})` : `Sent to (${sentRows.length})`}</Text>
          {editing && !isDraft && canAddSupplier && (
            <Button size="sm" colorScheme="blue" leftIcon={<FiUserPlus />} onClick={() => setAddOpen(true)}>Add supplier</Button>
          )}
        </Flex>
        <Box overflowX="auto" border="1px solid" borderColor="gray.200" borderRadius="md">
          <Table size="sm" aria-label="Sent to">
            <Thead bg="gray.50"><Tr><Th fontSize="xs">Supplier</Th><Th fontSize="xs">Email / phone</Th><Th fontSize="xs">How</Th><Th fontSize="xs">When</Th></Tr></Thead>
            <Tbody>
              {sentRows.map((e) => (
                <Tr key={e._id}>
                  <Td fontSize="sm" fontWeight="medium">{partyNameOf(e) || "Supplier"}{responseOf(e) === "withdrawn" ? " (withdrawn)" : ""}</Td>
                  {/* The address / number it was sent to (kept on the entry at send), else the master's for a draft */}
                  <Td fontSize="sm" color="fg.muted">{[e.email || e.supplier?.email, e.waNumber || e.supplier?.phoneNo].filter(Boolean).join(" · ") || "—"}</Td>
                  <Td fontSize="sm">{isDraft ? "Not sent yet" : SENT_VIA[e.sentVia] || e.sentVia || "—"}{e.addedAfterSend ? " · added later" : ""}</Td>
                  <Td fontSize="sm">{e.sentAt ? formatDateTime(e.sentAt) : "—"}</Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        </Box>
      </FieldSection>
    ),
    // 3 Responses: each supplier quoted / declined / waiting (tools only in edit mode)
    3: (
      <FieldSection label="Responses" id="rfq-responses">
        <SupplierResponsesPanel
          rfq={rfq}
          readOnly={!editing || !can.update || !isOpen}
          onEnterQuote={(supplier) => setQuoteFor({ supplier, quote: null })}
          onEditQuote={(supplier, quote) => setQuoteFor({ supplier, quote })}
          onChanged={() => invalidate("rfq")}
        />
      </FieldSection>
    ),
    // 4 Compare: the quotes side by side; select a supplier (or split) and create the PO in edit mode
    4: (
      <FieldSection label={`Compare${quotes.length ? ` (${plural(quotes.length, "quote")})` : ""}`} id="rfq-compare">
        {quotes.length ? (
          <>
            <Text fontSize="xs" color="fg.subtle" mb={2}>{responseSummaryText(quotes.length, rfq.suppliers || [])}</Text>
            <QuoteComparisonTable
              quotes={quotes}
              rfqItems={items}
              selectedQuoteId={released ? "" : idOf(rfq.selectedQuote) || ""}
              awards={rfq.awards || []}
              onSelectQuote={selectQuote}
              onAwardSplit={awardSplit}
              // With Quotation Review, step 4 has no Edit: the quotation's own upkeep (validity, remove) stays in its ⋮ menu
              onQuoteAction={(editing || reviewOn) && quoteActionsOpen ? quoteAction : undefined}
              onRemoveQuote={(editing || reviewOn) && canRemoveQuote ? (quote) => openDialog("removeQuote", "", quote) : undefined}
              // Selected but not sent for PO yet: "Undo selection…" in the selected supplier's ⋮ menu (user request 2026-10-23)
              onUndoSelection={editing && canUndoSelection ? () => openDialog("undoSelection") : undefined}
              isSelectable={editing && isSelectable}
              saving={busyKey === "select"}
            />
          </>
        ) : (
          <Text fontSize="sm" color="fg.muted">No quotes yet.</Text>
        )}
        {status === "closed" && fallbackRfq && (
          <Box mt={6}>
            {/* With Quotation Review the reviewer decides on the review; here it is shown only */}
            <RfqFallbackPanel rfq={fallbackRfq} canAct={!reviewOn && editing && can.approve} onChanged={() => invalidate("rfq")} />
          </Box>
        )}
      </FieldSection>
    ),
    // 5 with Quotation Review: where the quotes went (the review's selection and POs are on its own page)
    5: viaReview ? (
      <FieldSection label="Sent for Quotation Review" id="rfq-sent-for-review">
        {rfqReviewOf(rfq) ? (
          <Box fontSize="sm">
            <Text color="fg.default">
              {"Sent to "}
              <Link as={RouterLink} to={docUrlOf("quotationReview", rfqReviewOf(rfq)._id)} textDecoration="underline">{rfqReviewOf(rfq).csNumber || "Quotation Review"}</Link>
              {rfqReviewOf(rfq).sentAt ? ` on ${formatDateTime(rfqReviewOf(rfq).sentAt)}` : ""}
              {nameOf(rfqReviewOf(rfq).sentBy) ? ` by ${nameOf(rfqReviewOf(rfq).sentBy)}` : ""}
              {`, with ${plural(quotes.length, "quote")}.`}
            </Text>
            <Text color="fg.muted" mt={1}>The reviewer selects the supplier there. The RFQ&apos;s work ends here.</Text>
          </Box>
        ) : (
          <Text fontSize="sm" color="fg.muted">Not sent for Quotation Review yet.</Text>
        )}
      </FieldSection>
    ) : (
      <FieldSection label={`Sent for PO (${pos.length})`} id="rfq-sent-for-po">
        <Text fontSize="sm" color="fg.muted" mb={3}>
          {`Sent for PO${earliest(pos, "createdAt") ? ` on ${formatDateTime(earliest(pos, "createdAt"))}` : ""}. `}
          {pos.some((p) => !p.poNumber)
            ? "Each draft PO waits in Purchase Orders: the buyer checks it and sends it to the supplier (it gets its PO number then)."
            : "Every PO has been sent to its supplier."}
        </Text>
        <Box overflowX="auto" border="1px solid" borderColor="gray.200" borderRadius="md">
          <Table size="sm" aria-label="Purchase orders from this RFQ">
            {/* Items: awarded as decided, with what the PO orders now; Amount and Status: the PO as it is now */}
            <Thead bg="gray.50"><Tr><Th fontSize="xs">PO</Th><Th fontSize="xs">Supplier</Th><Th fontSize="xs">Items</Th><Th fontSize="xs" isNumeric title="The purchase order's total as it is now">Amount (PO now)</Th><Th fontSize="xs">Status</Th></Tr></Thead>
            <Tbody>
              {pos.map((p) => {
                const lines = (rfq.awards || []).filter((a) => String(idOf(a.purchaseOrder)) === String(p._id));
                const supplierId = String(idOf(p.supplier) || idOf(lines[0]?.supplier) || "");
                const supplierName = (lines[0] && partyNameOf(lines[0])) || p.supplier?.supplierName || partyNameOf((rfq.suppliers || []).find((e) => String(idOf(e.supplier)) === supplierId)) || "—";
                return (
                  <Tr key={p._id}>
                    <Td fontSize="sm" fontWeight="medium"><Link as={RouterLink} to={docUrlOf("po", p._id)} textDecoration="underline">{poLabelOf(p)}</Link></Td>
                    <Td fontSize="sm">{supplierName}</Td>
                    <Td fontSize="sm" color="fg.muted">{lines.length ? lines.map((a) => `${items[a.rfqItemIndex]?.itemName || `Line ${a.rfqItemIndex + 1}`}: ${awardText(awardFigures([a], a.rfqItemIndex), items[a.rfqItemIndex]?.unit)}`).join(", ") : "—"}</Td>
                    <Td fontSize="sm" isNumeric>{p.totalAmount ? formatMoney(p.totalAmount) : "—"}</Td>
                    <Td fontSize="sm"><StatusIndicator docType="po" doc={p} size="sm" /></Td>
                  </Tr>
                );
              })}
            </Tbody>
          </Table>
        </Box>
      </FieldSection>
    ),
  })[bodyStep];

  // Edit mode, at the bottom: Delete a draft / Cancel the RFQ (kept away from the step's buttons)
  // Cancel RFQ is on the RFQ list's row actions only (user decision 2026-10-23)
  const bottomLinks = rfq && editing && isDraft && can.delete && (
    <Flex gap={6} px={4} pb={4}>
      {isDraft && can.delete && (
        <Link as="button" type="button" fontSize="sm" color="indicator.red.fg" textDecoration="underline" onClick={() => openDialog("delete")}>Delete this draft</Link>
      )}
    </Flex>
  );

  // Connections: in the side panel, under the history lines (user decision 2026-10-23)
  const connections = rfq && (
    <ConnectionsPanel variant="side" groups={[
      { label: "Source", items: [
        { label: mrs.length > 1 ? "Material Requisitions" : "Material Requisition", count: mrs.length, docs: mrs.map((m) => ({ label: m.requisitionNo || "Open", to: viewUrlOf("mr", m._id) })) },
      ] },
      { label: "Purchase", items: [
        rfqReviewOf(rfq) && { label: "Quotation Review", count: 1, docs: [{ label: rfqReviewOf(rfq).csNumber || "Open", to: docUrlOf("quotationReview", rfqReviewOf(rfq)._id) }] },
        // With Quotation Review the POs are the review's (shown there), not the RFQ's
        !viaReview && { label: "Purchase Orders", count: pos.length, docs: pos.map((p) => ({ label: poLabelOf(p), to: docUrlOf("po", p._id) })) },
      ].filter(Boolean) },
    ]} />
  );

  // ---------------------------------------------------------------- side panel
  const sentAt = earliest(active, "sentAt");
  const lastQuoteAt = latest(active.filter((s) => responseOf(s) === "quoted"), "respondedAt");
  const meta = rfq ? [
    { key: "created", text: `Created by ${nameOf(rfq.createdBy) || "someone"}`, at: rfq.createdAt },
    sentAt && { key: "sent", text: `Sent to ${plural(active.length, "supplier")}${active[0]?.sentVia && active[0].sentVia !== "manual" ? ` by ${active[0].sentVia}` : ""}`, at: sentAt },
    lastQuoteAt && { key: "quote", text: `Last quote received (${counts.quoted} of ${active.length})`, at: lastQuoteAt },
    // With Quotation Review the reviewer selects (on the review's page): not an RFQ step
    rfq.selectedAt && !viaReview && { key: "selected", text: `Supplier selected by ${nameOf(rfq.selectedBy) || "someone"}`, at: rfq.selectedAt },
    viaReview && rfqReviewOf(rfq)?.sentAt && isRfqSentForReview(rfq) && { key: "sentForReview", text: `Sent for Quotation Review${nameOf(rfqReviewOf(rfq).sentBy) ? ` by ${nameOf(rfqReviewOf(rfq).sentBy)}` : ""}`, at: rfqReviewOf(rfq).sentAt },
    pos[0]?.createdAt && { key: "po", text: pos.length > 1 ? `Sent for PO (${pos.length} draft purchase orders)` : "Sent for PO (draft purchase order)", at: pos[0].createdAt },
    rfq.cancelledAt && { key: "cancelled", text: `Cancelled by ${nameOf(rfq.cancelledBy) || "someone"}`, at: rfq.cancelledAt },
    rfq.updatedAt && Math.abs(new Date(rfq.updatedAt) - new Date(rfq.createdAt)) > 10000 && { key: "edited", text: "Last changed", at: rfq.updatedAt },
  ].filter(Boolean) : [];

  const dialogProps = {
    undoSelection: { title: "Undo the supplier selection?", prompt: "No PO is made yet. The RFQ goes back to its quotes and you can select again (also a split). The undo is kept in the history.", placeholder: "Why (e.g. the supplier raised the price)", confirmLabel: "Undo selection", closeLabel: "Keep", colorScheme: "orange", minLength: 5, onConfirm: undoSelection },
    removeQuote: { title: `Remove ${dialogQuote?.quoteNumber || "this quotation"}?`, prompt: "The quotation is removed and its supplier is back to \"waiting for quote\": enter the correct one, or the supplier quotes again on its link. The reason is kept in the RFQ history.", placeholder: "Why (e.g. rates typed wrong)", confirmLabel: "Remove quotation", closeLabel: "Keep", colorScheme: "red", minLength: 5, onConfirm: removeQuote },
    sendForReview: { title: `Send ${rfq?.rfqNumber || "this RFQ"} for Quotation Review?`, prompt: `The ${plural(quotes.length, "quote")} are frozen as they are now for a reviewer, who selects the supplier (or splits the award) and sends it for PO. Quotes and suppliers cannot change here until the reviewer sends it back.`, placeholder: "Note for the reviewer (optional)", confirmLabel: "Send for Quotation Review", closeLabel: "Back", colorScheme: "blue", minLength: 0, onConfirm: sendForReview },
    delete: { title: `Delete ${rfq?.rfqNumber}?`, prompt: "The draft is removed for good. Its quantities are free to request again.", placeholder: "Note (optional)", confirmLabel: "Delete", closeLabel: "Keep", colorScheme: "red", minLength: 0, onConfirm: remove },
    extend: { title: `Record an extension of ${dialogQuote?.quoteNumber}`, prompt: "Same rates and terms, valid for longer. Say how the supplier confirmed it (email, phone, letter).", placeholder: "e.g. Confirmed by email on 12 Oct", confirmLabel: "Record extension", colorScheme: "blue", minLength: 5, onConfirm: confirmQuoteDialog, input: { label: "Valid until", type: "date" } },
  };
  const current = dialog ? dialogProps[dialog] : null;
  const poSuppliers = [...new Set(openAwards.map(partyNameOf).filter(Boolean))];

  // ---------------------------------------------------------------- render
  if (!rfq) {
    const notFound = docQuery.query?.isError;
    return (
      <Center minH="240px" flexDirection="column" gap={3}>
        {notFound ? (
          <>
            <Text fontSize="sm" color="fg.muted">{getErrorMessage(docQuery.query.error, "Vendor RFQ not found.")}</Text>
            <Button size="sm" variant="secondary" onClick={() => navigate(BASE)}>Back to Vendor RFQs</Button>
          </>
        ) : <Spinner size="md" color="fg.subtle" />}
      </Center>
    );
  }

  return (
    <>
      <DocPage
        // ERPNext's desk look, as Inventory › Review (owner 2026-11-16): the numbered steps on top, no right sidebar, the
        // connections as ERPNext's form dashboard, Comments above the RFQ's own Activity
        look="erp"
        breadcrumbs={[{ label: "Inventory" }, { label: "Vendor RFQ", to: BASE }]}
        steps={(
          <Box px={{ base: 2, md: "36px" }} pt="15px">
            <StepBar stepView={stepView} docType="rfq" currentStatus={status} steps={pageSteps.steps} doc={rfq} showViewingLine={false} />
          </Box>
        )}
        sidebar={false}
        dashboard={connections}
        title={rfq.rfqNumber}
        subtitle={mrs.map((m) => m.requisitionNo).filter(Boolean).join(", ") || undefined}
        indicator={<StatusIndicator docType="rfq" doc={rfq} size="md" />}
        primaryAction={primaryAction}
        extraActions={extraActions}
        busy={!!busyKey}
        notice={stepView.viewStep ? null : notice}
        stepBar={<StepBar stepView={stepView} docType="rfq" currentStatus={status} steps={pageSteps.steps} doc={rfq} showViewingLine={false} />}
        meta={meta}
        sideBelow={<AttachmentsPanel docType="rfq" docId={id} canEdit={can.update} isCancelled={status === "cancelled"} />}
        activity={(
          <>
            <DocTimeline docId={id} testId="rfq-comments" commentsOnly />
            <ActivityFeed docType="rfq" docId={id} queryKey={[...qk.inventory.rfq.detail(id), "activity"]} />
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
          onClose={() => !busyKey && closeDialog()}
        >
          {current.input && (
            <FormControl mb={3}>
              <FormLabel fontSize="xs" mb={1}>{current.input.label}</FormLabel>
              <Input size="sm" type={current.input.type} value={dialogDate} onChange={(e) => setDialogDate(e.target.value)} />
            </FormControl>
          )}
        </ReasonDialog>
      )}

      {addOpen && emailStatus !== undefined && (
        <AddRfqSupplierDialog
          isOpen
          onClose={() => setAddOpen(false)}
          rfq={rfq}
          emailStatus={emailStatus}
          onAdded={(res) => {
            setAddOpen(false);
            setEditing(false);
            if (res?.data?.email?.failed) showWarning("Supplier added", res.message);
            else showSuccess("Supplier added", res?.message || "The RFQ was sent to the new supplier");
            invalidate("rfq");
          }}
        />
      )}
      <SendRfqDialog isOpen={sendOpen} onClose={() => !busyKey && setSendOpen(false)} suppliers={active.map((s) => s.supplier || { _id: idOf(s.supplier), supplierName: "Supplier" })} onConfirm={send} sending={busyKey === "send"} />
      <QuoteEntryModal isOpen={!!quoteFor} onClose={() => !busyKey && setQuoteFor(null)} supplier={quoteFor?.supplier} rfqItems={items} onSave={saveQuote} saving={busyKey === "quote"} editingQuote={quoteFor?.quote || null} paymentTerms={rfq.paymentTerms} />

      {/* Which supplier's quote is being recorded (more than one still waiting) */}
      <AlertDialog isOpen={pickSupplier} leastDestructiveRef={pickBackRef} onClose={() => setPickSupplier(false)} isCentered size="sm">
        <AlertDialogOverlay>
          <AlertDialogContent>
            <AlertDialogHeader fontSize="md" fontWeight="medium">Whose quote?</AlertDialogHeader>
            <AlertDialogBody>
              <VStack align="stretch" spacing={2}>
                {pendingEntries.map((e) => (
                  <Button key={e._id} size="sm" variant="secondary" justifyContent="flex-start" onClick={() => { setPickSupplier(false); setQuoteFor({ supplier: e.supplier, quote: null }); }}>
                    {partyNameOf(e) || "Supplier"}
                  </Button>
                ))}
              </VStack>
            </AlertDialogBody>
            <AlertDialogFooter><Button ref={pickBackRef} size="sm" variant="secondary" onClick={() => setPickSupplier(false)}>Back</Button></AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialogOverlay>
      </AlertDialog>

      {/* Create PO confirmation: one PO per awarded supplier */}
      <AlertDialog isOpen={poConfirm} leastDestructiveRef={poBackRef} onClose={() => !busyKey && setPoConfirm(false)} isCentered size="sm">
        <AlertDialogOverlay>
          <AlertDialogContent>
            <AlertDialogHeader fontSize="md" fontWeight="medium">{poSuppliers.length > 1 ? `Send for PO: ${poSuppliers.length} draft purchase orders?` : "Send for PO?"}</AlertDialogHeader>
            <AlertDialogBody>
              <VStack align="stretch" spacing={2} fontSize="sm">
                <Text>{poSuppliers.length > 1 ? "One purchase order per supplier, for the lines awarded to it:" : `From the quotation of ${poSuppliers[0] || rfq.selectedSupplier?.supplierName || "the selected supplier"}${rfq.selectedQuote?.grandTotal ? ` (${formatMoney(rfq.selectedQuote.grandTotal)})` : ""}.`}</Text>
                {poSuppliers.length > 1 && poSuppliers.map((name) => (
                  <Text key={name} color="fg.muted">{name}: {openAwards.filter((a) => partyNameOf(a) === name).map((a) => `${items[a.rfqItemIndex]?.itemName || `Line ${a.rfqItemIndex + 1}`} ${formatQty(a.quantity, items[a.rfqItemIndex]?.unit)}`).join(", ")}</Text>
                ))}
                {alternates.length > 0 && (
                  <Text color="orange.700">This quote offers substitutes for {alternates.map((l) => l.itemName).join(", ")}. Sending for PO accepts them on the MR as substitute lines (needs the MR approval permission).</Text>
                )}
                <Text fontSize="xs" color="fg.subtle">{poSuppliers.length > 1 ? "Each is made as a draft" : "It is made as a draft"} in Purchase Orders, without a PO number: the buyer checks it there and submits it (the number comes then). You stay on this RFQ.</Text>
              </VStack>
            </AlertDialogBody>
            <AlertDialogFooter>
              <Button ref={poBackRef} size="sm" variant="secondary" onClick={() => setPoConfirm(false)} isDisabled={!!busyKey}>Back</Button>
              <Button size="sm" colorScheme="green" ml={2} onClick={generatePo} isLoading={busyKey === "po"}>Send for PO</Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialogOverlay>
      </AlertDialog>
    </>
  );
}

