import { useMemo, useRef, useState } from "react";
import { Link as RouterLink, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  AlertDialog, AlertDialogBody, AlertDialogContent, AlertDialogFooter, AlertDialogHeader, AlertDialogOverlay,
  Box, Button, Center, Flex, Link, Spinner, Table, Tbody, Td, Text, Th, Thead, Tr, VStack, useBreakpointValue,
} from "@chakra-ui/react";
import { qk, useDocQuery, useDocMutation, getErrorMessage } from "../../../api/query";
import { quotationReviewService, inventorySettingsService } from "../../../api/services/inventoryModule.service";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { useUser } from "../../../Admin/context/UserContext";
import {
  DocPage, StatusIndicator, FieldSection, FieldGrid, ConnectionsPanel, ActivityFeed,
  formatDate, formatDateTime, formatQty, plural,
} from "../../../shared/doc";
import { ReasonDialog, QuoteComparisonTable, RfqFallbackPanel, StepBar } from "../components";
import { openAwardsText } from "../components/RfqFallbackPanel";
import useStepView from "../hooks/useStepView";
import useInventoryEnums from "../hooks/useInventoryEnums";
import { csPageStepsOf } from "../utils/stepView.js";
import { docUrlOf, viewUrlOf, poLabelOf } from "../utils/docLifecycle";
import { isQuoteExpired, formatMoney, partyNameOf, awardFigures, awardText } from "../utils/quoteCompare.js";
import { CS_BASE, snapshotQuotesOf, snapshotLabel, historyText, lastHistory } from "../utils/quotationReview.js";

const nameOf = (u) => (u && typeof u === "object" ? u.name || u.userName || u.email : "") || "";
const idOf = (v) => (v && typeof v === "object" ? v._id : v) || null;
const sameId = (a, b) => !!idOf(a) && String(idOf(a)) === String(idOf(b));
/** The sender of a review selects on it only with the own right (by role, user decision 2026-10-25) */
const selfReviewText = (right) => `You sent this for review: only a role with '${right}' may select the supplier on it`;

/** Notice line (UI standard §3.2): where the CS stands and what the reader does next */
const csNotice = (cs, { pos, selfBlocked, ownRight, canAct, awardNames, rfq, needsDecision, openText }) => {
  if (!cs) return null;
  const by = (u) => (nameOf(u) ? ` by ${nameOf(u)}` : "");
  const sent = lastHistory(cs, ["sent_for_review"]);
  const sentBy = cs.sentBy || sent?.by;
  const sentAt = cs.sentAt || sent?.at;
  switch (cs.status) {
    case "pending_review": {
      const remark = sent?.comment || cs.remarks;
      const lead = `Sent for review${by(sentBy)}${sentAt ? ` on ${formatDateTime(sentAt)}` : ""}${cs.version > 1 ? ` (version ${cs.version})` : ""}${remark ? `: ${remark}` : ""}.`;
      // Said plainly (user, 2026-10-25): who cannot act here and who can
      if (selfBlocked) return { color: "orange", text: `${lead} ${selfReviewText(ownRight)}. Ask a reviewer, or log in as one.` };
      return { color: "orange", text: `${lead} ${canAct ? "Compare the quotes and select a supplier (or split the award), or send it back to the buyer." : "Waiting for a reviewer to select a supplier."}` };
    }
    case "selected": {
      const h = lastHistory(cs, ["selected", "reawarded"]);
      const who = awardNames.length ? awardNames.join(", ") : "a supplier";
      return { color: "blue", text: `Supplier selected: ${who}${by(h?.by || cs.selectedBy)}${h?.at || cs.selectedAt ? ` on ${formatDate(h?.at || cs.selectedAt)}` : ""}. ${canAct ? "Send for PO next (a draft purchase order per supplier)." : "Waiting to be sent for PO."}` };
    }
    case "sent_for_po": {
      // Said as it happened (a PO closed short is not a cancelled PO): "PO-… was closed short: 30 Pcs will not come"
      if (needsDecision) return { color: "orange", text: `${openText || "Part of the awarded quantity is not ordered"}. Give it to another supplier on this review or release it to a new RFQ.` };
      const segments = [`Sent for PO${(() => { const h = lastHistory(cs, ["sent_for_po"]); return h?.at ? ` on ${formatDate(h.at)}` : ""; })()}: `];
      pos.forEach((p, i) => {
        if (i) segments.push(", ");
        segments.push({ label: poLabelOf(p), to: docUrlOf("po", p._id) });
      });
      segments.push(pos.some((p) => !p.poNumber) ? ". The buyer checks each draft PO and sends it to the supplier." : ".");
      return { color: "green", segments };
    }
    case "returned": {
      const h = lastHistory(cs, ["sent_back"]);
      return { color: "yellow", segments: [
        `Sent back to the buyer${by(h?.by || cs.returnedBy)}${h?.at || cs.returnedAt ? ` on ${formatDate(h?.at || cs.returnedAt)}` : ""}${h?.comment || cs.returnRemark ? `: ${h?.comment || cs.returnRemark}` : ""}. The buyer changes the quotes on `,
        { label: rfq?.rfqNumber || "the RFQ", to: viewUrlOf("rfq", idOf(cs.vendorRFQ) || rfq?._id) },
        " and sends it for review again (a new version).",
      ] };
    }
    case "cancelled": {
      const h = lastHistory(cs, ["cancelled"]);
      return { color: "red", text: `Cancelled${by(h?.by || cs.cancelledBy)}${h?.at || cs.cancelledAt ? ` on ${formatDate(h?.at || cs.cancelledAt)}` : ""}${h?.comment || cs.cancelReason ? `: ${h?.comment || cs.cancelReason}` : ""}.` };
    }
    default:
      return null;
  }
};

/**
 * Quotation Review (Comparative Statement) document page: /admin/inventory/quotation-review/:id. The buyer sends an
 * RFQ's quotes here from its Compare step; the reviewer sees the same comparison grid with the figures frozen when
 * it was sent, selects a supplier (or splits the award), and sends the selection for PO (draft POs). Send back
 * returns it to the buyer (who may change the quotes and send it again as a new version); Cancel ends it.
 */
export default function QuotationReviewDoc() {
  const { labelOf } = useInventoryEnums();
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { user } = useUser() || {};
  const { showSuccess, showError, showWarning } = useCustomToast();
  const canApprove = hasPermission("quotationReview_approve");

  // ---------------------------------------------------------------- data
  const docQuery = useDocQuery(qk.inventory.quotationReview, quotationReviewService.getById, id, { meta: { silent: true } });
  const data = docQuery.data || null;
  const cs = data?.cs || null;
  const rfq = data?.rfq || null;
  const liveQuotes = useMemo(() => {
    if (Array.isArray(data?.quotes)) return data.quotes;
    // The RFQ's own quotations (as the RFQ page reads them) when the review did not send them apart
    return (rfq?.suppliers || []).filter((s) => s.quoteReceived && s.quoteId && typeof s.quoteId === "object").map((s) => ({ ...s.quoteId, supplier: s.supplier }));
  }, [data, rfq]);
  const status = cs?.status || "pending_review";
  const items = useMemo(() => rfq?.items || [], [rfq]);
  const frozenQuotes = useMemo(() => snapshotQuotesOf(cs, liveQuotes, items), [cs, liveQuotes, items]);

  // Whoever sent it for review selects only with the own right "Review own quotation" (a one-person purchase team);
  // the approval rules say which own rights the signed-in user holds (Super Admin: all)
  const rules = useQuery({
    queryKey: ["inventory", "settings", "approval-rules"],
    queryFn: async ({ signal }) => (await inventorySettingsService.getApprovalRules({ signal }))?.data ?? null,
    staleTime: 60 * 1000,
    retry: false,
    meta: { silent: true },
  });
  const sentEntry = lastHistory(cs, ["sent_for_review"]);
  const sentById = idOf(cs?.sentBy) || idOf(sentEntry?.by);
  const sentByMe = !!user?._id && !!sentById && String(sentById) === String(user._id);
  const selfBlocked = sentByMe && !rules.data?.ownRights?.quotationReview;
  const ownReviewRight = rules.data?.ownRightLabels?.quotationReview || "Review own quotation";

  const pos = useMemo(() => {
    const live = (rfq?.purchaseOrders?.length ? rfq.purchaseOrders : [rfq?.purchaseOrder]).filter((p) => p && typeof p === "object");
    const mine = (cs?.purchaseOrders || []).filter(Boolean).map((p) => (typeof p === "object" ? p : { _id: p }));
    // The review's own POs (an amended PO stays on it; a deleted draft is gone: the server populates only live ones),
    // with the RFQ's copy where it has one (awards, totals)
    const ours = mine.length ? mine.filter((p) => p.poStatus || live.some((l) => sameId(l._id, p._id))).map((p) => ({ ...p, ...(live.find((l) => sameId(l._id, p._id)) || {}) })) : live;
    return ours.filter((p) => p && p._id);
  }, [rfq, cs]);
  const mrs = useMemo(() => {
    const list = (cs?.materialRequisitions?.length ? cs.materialRequisitions : rfq?.materialRequisitions?.length ? rfq.materialRequisitions : [rfq?.materialRequisition]).filter(Boolean);
    return list.map((m) => (typeof m === "object" ? m : { _id: m }));
  }, [cs, rfq]);
  const awards = rfq?.awards || [];
  const openAwards = awards.filter((a) => !a.purchaseOrder);
  const awardNames = [...new Set(awards.map(partyNameOf).filter(Boolean))].concat(awards.length ? [] : (cs?.selectedSuppliers || []));
  // Released: the only award was dropped after its PO was cancelled; another supplier may be selected here
  const released = rfq?.rfqStatus === "closed" && !awards.length && !rfq?.purchaseOrderGenerated;
  const fallbackRfq = useMemo(() => {
    if (!rfq) return null;
    const needs = (a) => !a.purchaseOrder && (a.releasedFrom || a.replacesPurchaseOrder || isQuoteExpired(a.quote?.validUntil) || rfq.purchaseOrderGenerated);
    const list = (rfq.awards || []).filter((a) => a.purchaseOrder || needs(a));
    return list.some(needs) ? { ...rfq, awards: list } : null;
  }, [rfq]);
  const hasWinner = !!(rfq?.selectedQuote || awards.length);

  // Two steps (user decision 2026-10-25, like every document page): Review → Sent for PO. A review sent for PO opens
  // on Sent for PO; Review shows the comparison as it was
  const needsDecision = status === "sent_for_po" && !!fallbackRfq;
  const pageSteps = csPageStepsOf(cs, { needsDecision });
  const stepView = useStepView({
    currentStep: pageSteps.currentStep,
    maxStep: pageSteps.maxStep,
    reachedStep: pageSteps.reachedStep,
    isCancelled: status === "cancelled",
    loaded: !!cs,
  });
  const bodyStep = stepView.viewStep || Math.max(1, Math.min(pageSteps.currentStep || pageSteps.reachedStep || 1, 2));
  const poSentEntry = lastHistory(cs, ["sent_for_po"]);

  // ---------------------------------------------------------------- actions
  const mutation = useDocMutation((fn, ...args) => fn(...args), { entity: qk.inventory.quotationReview, id, invalidate: "quotationReview", writeDoc: false });
  const act = mutation.run;
  const [busyKey, setBusyKey] = useState(null);
  const [dialog, setDialog] = useState(null); // "sendBack" | "cancel" | "undo"
  const [poConfirm, setPoConfirm] = useState(false);
  const poBackRef = useRef();
  const poRunning = useRef(false);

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

  const selectQuote = (quoteId, selectionReason = "") => run("select", () => act(quotationReviewService.select, id, { quoteId, selectionReason }), { success: ["Supplier selected", "Send for PO next"] }).catch(toastError("Could not select"));
  const awardSplit = (list, selectionReason = "") => run("select", () => act(quotationReviewService.select, id, { awards: list, selectionReason }), {
    success: () => { const n = new Set(list.map((a) => String(a.quoteId))).size; return ["Award saved", n > 1 ? `Split between ${n} suppliers; send for PO next` : "Send for PO next"]; },
  }).catch(toastError("Could not save the award"));
  const undoSelection = (reason) => run("undo", () => act(quotationReviewService.undoSelection, id, { reason }), { success: ["Selection undone", "Compare the quotes and select again"], done: () => setDialog(null) });
  const sendBack = (remark) => run("sendBack", () => act(quotationReviewService.sendBack, id, { remark }), { success: ["Sent back", "The buyer can change the quotes and send it again"], done: () => setDialog(null) });
  const cancel = (reason) => run("cancel", () => act(quotationReviewService.cancel, id, { reason }), { success: ["Cancelled", `${cs?.csNumber} was cancelled`], done: () => setDialog(null) });

  // Awarded lines where the supplier offers another spec: Send for PO accepts them on the MR as substitutes
  const awardedQuoteIds = new Set(openAwards.map((a) => String(idOf(a.quote))));
  const alternates = liveQuotes.filter((q) => awardedQuoteIds.has(String(q._id)))
    .flatMap((q) => (q.items || []).filter((line, i) => line.hasAlternateSpec && line.isAvailable !== false && Number(line.quotedQty) > 0 && openAwards.some((a) => String(idOf(a.quote)) === String(q._id) && a.rfqItemIndex === (line.rfqItemIndex ?? i))));
  const sendForPo = async () => {
    // A double click sends once (the server refuses a second one anyway)
    if (poRunning.current) return;
    poRunning.current = true;
    try {
      await run("po", () => act(quotationReviewService.sendForPo, id, alternates.length ? { acceptSubstitutes: true } : {}), {
        done: (r) => {
          setPoConfirm(false);
          const made = r?.data?.purchaseOrders || [];
          const skipped = r?.data?.skipped || [];
          if (skipped.length) showWarning("Quotation expired", `${skipped.map((q) => `${q.quoteNumber} (${q.supplier}) expired on ${formatDate(q.validUntil)}`).join("; ")}. No PO for it: ask the supplier to extend, or give the quantity to another supplier.`);
          if (made.length) {
            showSuccess("Sent for PO", r?.message || (made.length > 1 ? `${made.length} draft purchase orders were made` : "The draft purchase order was made"));
            // The draft PO opens (the buyer checks it and sends it to the supplier)
            navigate(docUrlOf("po", idOf(made[0])));
          }
        },
      });
    } catch (error) {
      setPoConfirm(false);
      toastError("Could not send for PO")(error);
    } finally {
      poRunning.current = false;
    }
  };

  // ---------------------------------------------------------------- head
  const blockedWhy = !canApprove ? "You cannot review quotations" : selfBlocked ? selfReviewText(ownReviewRight) : "";
  const canAct = canApprove && !selfBlocked;
  // What the server would accept now for this user (GET /quotation-review/:id `actions`); the same rules as a fallback
  const serverActions = data?.actions || null;
  const allowed = (key, local) => (serverActions && typeof serverActions[key] === "boolean" ? serverActions[key] : local);
  // Select in the grid: pending review (also after the only award was released), nothing selected yet; the server's
  // actions.select also holds the RFQ-status rule (reasonCannotSelect says why not)
  const isSelectable = allowed("select", canAct && data?.canSelect !== false && status === "pending_review") && (released || !hasWinner);
  // Send for PO: a selection with lines not on a PO (not the quantity released from a failed PO: re-award it first)
  const canSendForPo = allowed("sendForPo", canAct && status === "selected" && openAwards.some((a) => !a.releasedFrom));
  const canUndo = allowed("undoSelection", canAct && status === "selected" && !awards.some((a) => a.purchaseOrder || a.releasedFrom));
  const canSendBack = allowed("sendBack", canAct && status === "pending_review");
  const canCancel = allowed("cancel", canAct && ["pending_review", "selected", "returned"].includes(status));
  const canFallback = allowed("reaward", canAct) || allowed("dropAward", canAct);

  let primaryAction = null;
  let secondaryAction = null;
  const extraActions = [];
  const disabled = (label, why = blockedWhy) => ({ label, onClick: () => {}, isDisabled: true, tooltip: why || "Not possible now" });
  if (cs && status === "pending_review") {
    secondaryAction = canSendBack ? { label: "Send back…", onClick: () => setDialog("sendBack") } : disabled("Send back…");
    extraActions.push(canCancel ? { label: "Cancel…", danger: true, onClick: () => setDialog("cancel") } : disabled("Cancel…"));
  }
  if (cs && status === "returned") {
    extraActions.push(canCancel ? { label: "Cancel…", danger: true, onClick: () => setDialog("cancel") } : disabled("Cancel…"));
  }
  if (cs && status === "selected") {
    primaryAction = canSendForPo ? { label: "Send for PO", onClick: () => setPoConfirm(true), shortcut: "mod+s" } : disabled("Send for PO", blockedWhy || "Nothing left to send for PO");
    extraActions.push(canUndo ? { label: "Undo selection…", onClick: () => setDialog("undo") } : disabled("Undo selection…", blockedWhy || "A purchase order was made from this selection"));
    // Only a review still pending goes back to the buyer: undo the selection first
    secondaryAction = disabled("Send back…", blockedWhy || "Undo the selection first: only a review pending a decision can be sent back");
    extraActions.push(canCancel ? { label: "Cancel…", danger: true, onClick: () => setDialog("cancel") } : disabled("Cancel…", blockedWhy || "A purchase order was made from this review"));
  }

  const notice = csNotice(cs, { pos, selfBlocked: selfBlocked && ["pending_review", "selected"].includes(status), ownRight: ownReviewRight, canAct, awardNames, rfq, needsDecision, openText: openAwardsText(fallbackRfq) });

  // ---------------------------------------------------------------- body
  const link = (to, label) => <Link as={RouterLink} to={to} textDecoration="underline">{label}</Link>;
  const rfqId = idOf(cs?.vendorRFQ) || rfq?._id;
  const rfqNumber = cs?.vendorRFQ?.rfqNumber || rfq?.rfqNumber;
  const lowest = (cs?.snapshot?.suppliers || []).find((s) => s.lowest) || null;
  const detailColumns = cs ? [
    [
      { name: "rfq", label: "Vendor RFQ", display: rfqId ? link(viewUrlOf("rfq", rfqId), rfqNumber || "Open") : null },
      // Every quote compared here was made on the RFQ's payment terms (the suppliers cannot choose them)
      { name: "paymentTerms", label: "Payment terms (RFQ)", value: labelOf("paymentTerms", rfq?.paymentTerms) },
      { name: "mrs", label: mrs.length > 1 ? "Material Requisitions" : "Material Requisition", display: mrs.length ? <Flex gap={2} wrap="wrap">{mrs.map((m) => <Box key={m._id}>{link(viewUrlOf("mr", m._id), m.requisitionNo || "Open")}</Box>)}</Flex> : null },
      { name: "sentBy", label: "Sent for review by", value: nameOf(cs.sentBy || sentEntry?.by) },
      { name: "sentAt", label: "Sent on", value: formatDateTime(cs.sentAt || sentEntry?.at) },
    ],
    [
      { name: "version", label: "Version", value: cs.version ? `v ${cs.version}` : "" },
      { name: "suppliers", label: "Suppliers compared", value: cs.snapshot?.suppliers?.length ? String(cs.snapshot.suppliers.length) : "" },
      { name: "lowest", label: "Lowest total (as sent)", value: lowest ? `${formatMoney(lowest.grandTotal)} · ${lowest.supplierName}` : "" },
    ],
    [
      { name: "selected", label: awardNames.length > 1 ? "Awarded to" : "Selected supplier", value: awardNames.join(", ") },
      { name: "selectionReason", label: "Why this supplier", value: cs.selectionReason || rfq?.selectionReason },
      { name: "remarks", label: "Remarks from the buyer", value: sentEntry?.comment || cs.remarks, type: "textarea" },
    ],
  ] : [];

  const compare = (
    <FieldSection id="cs-compare" label={`Compare (${plural(frozenQuotes.length, "quote")})`}>
      <Text fontSize="xs" color="fg.subtle" mb={2} data-testid="cs-snapshot-label">
        Figures {snapshotLabel(cs)}. Where a quotation changed since, the figure now is shown under it.
      </Text>
      {frozenQuotes.length ? (
        <QuoteComparisonTable
          quotes={frozenQuotes}
          liveQuotes={liveQuotes}
          rfqItems={items}
          selectedQuoteId={released ? "" : idOf(rfq?.selectedQuote) || ""}
          awards={awards}
          onSelectQuote={selectQuote}
          onAwardSplit={awardSplit}
          onUndoSelection={canUndo ? () => setDialog("undo") : undefined}
          isSelectable={isSelectable}
          saving={busyKey === "select"}
        />
      ) : (
        <Text fontSize="sm" color="fg.muted">No quotes in this review.</Text>
      )}
      {!isSelectable && status === "pending_review" && (data?.reasonCannotSelect || blockedWhy) && (
        <Text fontSize="xs" color="fg.subtle" mt={2} data-testid="cs-cannot-select">{data?.reasonCannotSelect || blockedWhy}</Text>
      )}
      {status === "selected" && fallbackRfq && (
        <Box mt={6}>
          <RfqFallbackPanel
            rfq={fallbackRfq}
            scope="this review"
            canAct={canFallback}
            actions={{
              fallbackOptions: (source) => quotationReviewService.fallbackOptions(id, source),
              reaward: (body) => act(quotationReviewService.reaward, id, body),
              dropAward: (body) => act(quotationReviewService.dropAward, id, body),
            }}
            onChanged={() => {}}
          />
        </Box>
      )}
    </FieldSection>
  );

  // Step 2 Sent for PO: who sent it and when, the draft POs it made and where each stands; a PO that failed leaves an
  // award to give to another supplier or release (decided here)
  const sentForPo = (
    <FieldSection label={`Sent for PO (${pos.length})`} id="cs-sent-for-po">
      <Text fontSize="sm" color="fg.muted" mb={3}>
        {`Sent for PO${poSentEntry?.at ? ` on ${formatDateTime(poSentEntry.at)}` : ""}${nameOf(poSentEntry?.by) ? ` by ${nameOf(poSentEntry.by)}` : ""}. `}
        {pos.some((p) => !p.poNumber)
          ? "Each draft PO waits in Purchase Orders: the buyer checks it and sends it to the supplier (it gets its PO number then)."
          : pos.length ? "Every PO has been sent to its supplier." : ""}
      </Text>
      {pos.length > 0 && (
        <Box>
          <Box overflowX="auto" border="1px solid" borderColor="gray.200" borderRadius="md">
            <Table size="sm" aria-label="Purchase orders from this review">
              <Thead bg="gray.50"><Tr><Th fontSize="xs">PO</Th><Th fontSize="xs">Supplier</Th><Th fontSize="xs">Items</Th><Th fontSize="xs" isNumeric>Amount (PO now)</Th><Th fontSize="xs">Status</Th></Tr></Thead>
              <Tbody>
                {pos.map((p) => {
                  const lines = awards.filter((a) => sameId(a.purchaseOrder, p._id));
                  return (
                    <Tr key={p._id}>
                      <Td fontSize="sm" fontWeight="medium">{link(docUrlOf("po", p._id), poLabelOf(p))}</Td>
                      <Td fontSize="sm">{(lines[0] && partyNameOf(lines[0])) || p.supplier?.supplierName || p.supplierName || "—"}</Td>
                      <Td fontSize="sm" color="fg.muted">{lines.length ? lines.map((a) => `${items[a.rfqItemIndex]?.itemName || `Line ${a.rfqItemIndex + 1}`}: ${awardText(awardFigures([a], a.rfqItemIndex), items[a.rfqItemIndex]?.unit)}`).join(", ") : "—"}</Td>
                      <Td fontSize="sm" isNumeric>{p.totalAmount ? formatMoney(p.totalAmount) : "—"}</Td>
                      <Td fontSize="sm">{p.poStatus ? <StatusIndicator docType="po" doc={p} size="sm" /> : "—"}</Td>
                    </Tr>
                  );
                })}
              </Tbody>
            </Table>
          </Box>
        </Box>
      )}
      {status === "sent_for_po" && fallbackRfq && (
        <Box mt={6}>
          <RfqFallbackPanel
            rfq={fallbackRfq}
            scope="this review"
            canAct={canFallback}
            actions={{
              fallbackOptions: (source) => quotationReviewService.fallbackOptions(id, source),
              reaward: (body) => act(quotationReviewService.reaward, id, body),
              dropAward: (body) => act(quotationReviewService.dropAward, id, body),
            }}
            onChanged={() => {}}
          />
        </Box>
      )}
    </FieldSection>
  );

  const details = (
    <>
      <FieldSection>
        <FieldGrid mode="read" columns={detailColumns} />
      </FieldSection>
      <FieldSection label={`Items (${items.length})`}>
        <Box overflowX="auto" border="1px solid" borderColor="gray.200" borderRadius="md">
          <Table size="sm" aria-label="Items in this review">
            <Thead bg="gray.50"><Tr><Th fontSize="xs">Item</Th><Th fontSize="xs" isNumeric>Qty</Th></Tr></Thead>
            <Tbody>
              {(cs?.snapshot?.lines?.length ? cs.snapshot.lines : items).map((l, i) => (
                <Tr key={l.rfqItemId || l._id || i}>
                  <Td fontSize="sm">{l.itemName}</Td>
                  <Td fontSize="sm" isNumeric>{formatQty(l.quantity, l.unit)}</Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        </Box>
      </FieldSection>
    </>
  );

  const history = (
    <FieldSection label="Review history" id="cs-history">
      {(cs?.history || []).length ? (
        <VStack align="stretch" spacing={2} data-testid="cs-history">
          {[...(cs.history || [])].sort((a, b) => new Date(a.at) - new Date(b.at)).map((h, i) => (
            <Box key={`${h.type}-${h.at}-${i}`} fontSize="sm" borderBottom="1px solid" borderColor="border.default" pb={2}>
              <Text color="fg.default">{historyText(h)}{nameOf(h.by) ? ` · ${nameOf(h.by)}` : ""}</Text>
              <Text fontSize="xs" color="fg.subtle">{formatDateTime(h.at)}</Text>
              {h.comment && <Text fontSize="sm" color="fg.muted" whiteSpace="pre-wrap">{h.comment}</Text>}
            </Box>
          ))}
        </VStack>
      ) : <Text fontSize="sm" color="fg.muted">Nothing yet.</Text>}
    </FieldSection>
  );

  const tabs = [
    { key: "compare", label: "Comparison", content: compare },
    { key: "details", label: "Details", content: details },
    { key: "history", label: "History", content: history },
  ];

  // ---------------------------------------------------------------- side panel
  const connections = cs && (
    <ConnectionsPanel variant="side" groups={[
      { label: "Source", items: [
        { label: "Vendor RFQ", count: rfqId ? 1 : 0, docs: rfqId ? [{ label: rfqNumber || "Open", to: viewUrlOf("rfq", rfqId) }] : [] },
        { label: mrs.length > 1 ? "Material Requisitions" : "Material Requisition", count: mrs.length, docs: mrs.map((m) => ({ label: m.requisitionNo || "Open", to: viewUrlOf("mr", m._id) })) },
      ] },
      { label: "Purchase", items: [
        { label: "Purchase Orders", count: pos.length, docs: pos.map((p) => ({ label: poLabelOf(p), to: docUrlOf("po", p._id) })) },
      ] },
    ]} />
  );
  const meta = cs ? [...(cs.history || [])].sort((a, b) => new Date(a.at) - new Date(b.at)).map((h, i) => ({
    key: `${h.type}-${i}`, text: `${historyText(h)}${nameOf(h.by) ? ` by ${nameOf(h.by)}` : ""}`, at: h.at, comment: h.comment || undefined,
  })) : [];
  const sidePanelShown = useBreakpointValue({ base: false, lg: true }, { ssr: false });

  const dialogProps = {
    sendBack: { title: `Send ${cs?.csNumber || "this review"} back to the buyer?`, prompt: "The RFQ opens again for the buyer: quotes and suppliers can be changed, then it is sent for review again as a new version. Your remark is kept in the history.", placeholder: "What should the buyer do? (e.g. get a better rate from Alpha)", confirmLabel: "Send back", closeLabel: "Keep", colorScheme: "orange", minLength: 5, onConfirm: sendBack },
    cancel: { title: `Cancel ${cs?.csNumber || "this review"}?`, prompt: "The review ends here and nothing is selected. The RFQ opens again for the buyer. The reason is kept in the history.", placeholder: "Why (e.g. the requirement was dropped)", confirmLabel: "Cancel review", closeLabel: "Keep", colorScheme: "red", minLength: 5, onConfirm: cancel },
    undo: { title: "Undo the supplier selection?", prompt: "No PO is made yet. The review goes back to Pending review and a supplier can be selected again (also a split). The undo is kept in the history.", placeholder: "Why (e.g. the supplier raised the price)", confirmLabel: "Undo selection", closeLabel: "Keep", colorScheme: "orange", minLength: 5, onConfirm: undoSelection },
  };
  const current = dialog ? dialogProps[dialog] : null;
  const poSuppliers = [...new Set(openAwards.map(partyNameOf).filter(Boolean))];

  // ---------------------------------------------------------------- render
  if (!cs) {
    const failed = docQuery.isError;
    return (
      <Center minH="240px" flexDirection="column" gap={3}>
        {failed ? (
          <>
            <Text fontSize="sm" color="fg.muted">{getErrorMessage(docQuery.error, "Quotation review not found.")}</Text>
            <Button size="sm" variant="secondary" onClick={() => navigate(CS_BASE)}>Back to Quotation Review</Button>
          </>
        ) : <Spinner size="md" color="fg.subtle" />}
      </Center>
    );
  }

  return (
    <>
      <DocPage
        title={cs.csNumber}
        subtitle={[rfqNumber, mrs.map((m) => m.requisitionNo).filter(Boolean).join(", ")].filter(Boolean).join(" · ") || undefined}
        indicator={<StatusIndicator docType="quotationReview" doc={cs} size="md" />}
        primaryAction={primaryAction}
        secondaryAction={secondaryAction}
        extraActions={extraActions}
        busy={!!busyKey}
        notice={notice}
        stepBar={<StepBar stepView={stepView} docType="quotationReview" currentStatus={status} steps={pageSteps.steps} doc={cs} metaOf={(n) => (n === 1 ? { at: cs.sentAt || sentEntry?.at, by: nameOf(cs.sentBy || sentEntry?.by) } : { at: poSentEntry?.at, by: nameOf(poSentEntry?.by) })} />}
        tabs={bodyStep === 1 ? tabs : undefined}
        meta={meta}
        sideBelow={connections}
        activity={<ActivityFeed docType="quotationReview" docId={id} queryKey={[...qk.inventory.quotationReview.detail(id), "activity"]} hideTypes={sidePanelShown ? HIDDEN_WITH_SIDE_PANEL : undefined} />}
      >
        {bodyStep === 2 ? sentForPo : null}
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

      {/* Send for PO: one draft PO per awarded supplier */}
      <AlertDialog isOpen={poConfirm} leastDestructiveRef={poBackRef} onClose={() => !busyKey && setPoConfirm(false)} isCentered size="sm">
        <AlertDialogOverlay>
          <AlertDialogContent>
            <AlertDialogHeader fontSize="md" fontWeight="medium">{poSuppliers.length > 1 ? `Send for PO: ${poSuppliers.length} draft purchase orders?` : "Send for PO?"}</AlertDialogHeader>
            <AlertDialogBody>
              <VStack align="stretch" spacing={2} fontSize="sm">
                <Text>{poSuppliers.length > 1 ? "One purchase order per supplier, for the lines awarded to it:" : `From the quotation of ${poSuppliers[0] || rfq?.selectedSupplier?.supplierName || "the selected supplier"}.`}</Text>
                {poSuppliers.length > 1 && poSuppliers.map((name) => (
                  <Text key={name} color="fg.muted">{name}: {openAwards.filter((a) => partyNameOf(a) === name).map((a) => `${items[a.rfqItemIndex]?.itemName || `Line ${a.rfqItemIndex + 1}`} ${formatQty(a.quantity, items[a.rfqItemIndex]?.unit)}`).join(", ")}</Text>
                ))}
                {alternates.length > 0 && (
                  <Text color="orange.700">This quote offers substitutes for {alternates.map((l) => l.itemName).join(", ")}. Sending for PO accepts them on the MR as substitute lines.</Text>
                )}
                <Text fontSize="xs" color="fg.subtle">{poSuppliers.length > 1 ? "Each is made as a draft" : "It is made as a draft"} in Purchase Orders, without a PO number: the buyer checks it and sends it to the supplier (the number comes then). The draft PO opens next.</Text>
              </VStack>
            </AlertDialogBody>
            <AlertDialogFooter>
              <Button ref={poBackRef} size="sm" variant="secondary" onClick={() => setPoConfirm(false)} isDisabled={!!busyKey}>Back</Button>
              <Button size="sm" colorScheme="green" ml={2} onClick={sendForPo} isLoading={busyKey === "po"}>Send for PO</Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialogOverlay>
      </AlertDialog>
    </>
  );
}

const HIDDEN_WITH_SIDE_PANEL = [];
