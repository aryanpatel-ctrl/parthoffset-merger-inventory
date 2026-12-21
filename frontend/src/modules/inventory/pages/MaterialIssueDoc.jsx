import { useMemo, useState } from "react";
import { Link as RouterLink, useNavigate, useParams } from "react-router-dom";
import { Box, Button, Center, Flex, Input, Link, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Spinner, Text, Textarea, useBreakpointValue } from "@chakra-ui/react";
import { qk, useFormDocQuery, useDocActions, getErrorMessage } from "../../../api/query";
import { materialIssueService } from "../../../api/services/inventoryModule.service";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import {
  DocPage, StatusIndicator, FieldSection, FieldGrid, ItemsGrid, ConnectionsPanel, ActivityFeed,
  formatDate, formatNumber, formatQty, formatMoney, formatRate,
} from "../../../shared/doc";
import { ReasonDialog, StepBar } from "../components";
import useStepView from "../hooks/useStepView";
import { getStepForStatus, reachedStepOf, displayStepsFor } from "../utils/stepView.js";
import { DOCSTATUS, docstatusOf, amendedFromOf, docUrlOf, viewUrlOf } from "../utils/docLifecycle";
import { stockItemDocs } from "../utils/stockMovement";
import { useAmend } from "../utils/useAmend";
import useInventoryEnums from "../hooks/useInventoryEnums";
import { stockHint } from "../utils/materialIssue.js";

const BASE = "/admin/inventory/material-issue";
// The job card's own page (Admin/routesRegistry.js: crud("job-card-generate", ...))
const JOB_CARD_BASE = "/admin/job-card-generate/view";
const money = formatMoney;
const nameOf = (u) => (u && typeof u === "object" ? u.name || u.userName || u.username || u.email : "") || "";
const idOf = (v) => (v && typeof v === "object" ? v._id : v) || null;
const num = (v) => Number(v) || 0;

/** Job card number: JobCardGenerate.jobCardNo is a JobSheetPreparation (jobCardNo.jobCardNo) or a plain string */
const jobCardNumberOf = (jobCard) => {
  if (!jobCard || typeof jobCard !== "object") return "";
  if (jobCard.jobCardNo && typeof jobCard.jobCardNo === "object") return jobCard.jobCardNo.jobCardNo || "";
  return jobCard.jobCardNo || jobCard.jobCardNumber || "";
};

/** The "Cancelled: ..." line the server appends to the remarks when an issue is cancelled */
const cancelReasonOf = (issue) => {
  const line = String(issue?.remarks || "").split("\n").reverse().find((l) => /^Cancelled: /.test(l));
  return line ? line.replace(/^Cancelled: /, "") : "";
};
/** The remarks without the server's "Cancelled: ..." line (shown on its own in the notice) */
const remarksWithoutCancel = (issue) => String(issue?.remarks || "").split("\n").filter((l) => !/^Cancelled: /.test(l)).join("\n");

/**
 * Confirm receipt (owner 2026-12-13, the workflow PDF: "receiver confirms actual qty"): the floor says what arrived per
 * line (all of it unless changed); what did not goes back to the store and stays open on the MR, with the note why
 */
function ReceiveDialog({ issue, isOpen, busy, onClose, onConfirm }) {
  const lines = issue?.items || [];
  const [got, setGot] = useState({});
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const qtyOf = (l, i) => (got[i] === undefined ? String(num(l.issuedQty) - num(l.returnedQty)) : got[i]);
  const missing = lines.reduce((t, l, i) => t + Math.max(0, num(l.issuedQty) - num(l.returnedQty) - num(qtyOf(l, i))), 0);
  const over = lines.some((l, i) => num(qtyOf(l, i)) > num(l.issuedQty) - num(l.returnedQty));
  const why = over ? "More arrived than was issued" : missing > 0 && note.trim().length < 5 ? "Say what happened to what did not arrive" : "";
  const confirm = async () => {
    setError("");
    try {
      await onConfirm({ note: note.trim(), items: lines.map((l, i) => ({ itemIndex: i, receivedQty: num(qtyOf(l, i)) })) });
      setGot({}); setNote("");
    } catch (err) {
      setError(getErrorMessage(err, "Not confirmed"));
    }
  };
  return (
    <Modal isOpen={isOpen} onClose={onClose} size="lg">
      <ModalOverlay />
      <ModalContent>
        <ModalHeader>{`Confirm receipt of ${issue?.issueNumber}`}</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          {lines.map((l, i) => (
            <Flex key={l._id || i} align="center" justify="space-between" gap={3} py={2} borderBottom="1px solid" borderColor="border.default">
              <Box minW={0}>
                <Text fontSize="sm" fontWeight="600" noOfLines={1}>{l.itemName}</Text>
                <Text fontSize="xs" color="fg.subtle">{`Issued ${formatQty(num(l.issuedQty) - num(l.returnedQty), l.unit)}`}</Text>
              </Box>
              <Flex align="center" gap={2}>
                <Text fontSize="xs" color="fg.subtle">Arrived</Text>
                <Input size="sm" type="number" min={0} w="7rem" value={qtyOf(l, i)} onChange={(e) => setGot((g) => ({ ...g, [i]: e.target.value }))} data-testid={`mi-received-${i + 1}`} />
              </Flex>
            </Flex>
          ))}
          {missing > 0 && <Text fontSize="sm" mt={3} color="indicator.orange.fg" data-testid="mi-receive-missing">{`${formatNumber(missing)} did not arrive: back to the store, still open on the MR`}</Text>}
          <Text fontSize="xs" color="fg.subtle" mt={3} mb={1}>{missing > 0 ? "What happened to it" : "Note (optional)"}</Text>
          <Textarea size="sm" rows={2} value={note} onChange={(e) => setNote(e.target.value)} data-testid="mi-receive-note" />
          {error && <Text fontSize="sm" mt={2} color="indicator.red.fg">{error}</Text>}
        </ModalBody>
        <ModalFooter gap={2}>
          <Button size="sm" variant="ghost" onClick={onClose}>Close</Button>
          <Button size="sm" colorScheme="green" isLoading={busy} isDisabled={!!why} title={why || undefined} onClick={confirm} data-testid="mi-receive-confirm">Confirm receipt</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/**
 * Notice line of an issue (UI standard §3.2): one sentence that says where the document stands and what is
 * expected next.
 */
const issueNotice = (issue, { canIssue, canReturn }) => {
  if (!issue) return null;
  const s = issue.issueStatus;
  const items = issue.items || [];
  const totalIssued = items.reduce((t, l) => t + num(l.issuedQty), 0);
  const totalReturned = items.reduce((t, l) => t + num(l.returnedQty), 0);
  const to = nameOf(issue.issuedTo);
  if (s === "cancelled") {
    const reason = cancelReasonOf(issue);
    return { color: "red", text: `Cancelled${reason ? `: ${reason}` : ""}. Nothing left stock against this document.` };
  }
  if (s === "draft") {
    return { color: "blue", text: canIssue ? "Draft. Check the lines, then issue the material." : "Draft, waiting to be issued." };
  }
  if (s === "issued" && issue.waitingReceipt) {
    return { color: "orange", text: `Issued${issue.issuedAt ? ` on ${formatDate(issue.issuedAt)}` : ""}${to ? ` to ${to}` : ""}. Waiting for the floor to confirm what arrived.` };
  }
  if (s === "issued") {
    return { color: "green", text: `Issued${issue.issuedAt ? ` on ${formatDate(issue.issuedAt)}` : ""}${nameOf(issue.issuedBy) ? ` by ${nameOf(issue.issuedBy)}` : ""}${to ? ` to ${to}` : ""}.${canReturn ? " Unused material can be recorded as returned." : ""}` };
  }
  if (s === "partially_returned") {
    const sameUnit = new Set(items.map((l) => l.unit)).size === 1 ? items[0]?.unit : "";
    return { color: "orange", text: `${formatQty(totalReturned, sameUnit)} of ${formatQty(totalIssued, sameUnit)} came back; the rest is still out${to ? ` with ${to}` : ""}.${canReturn ? " Record further returns as they arrive." : ""}` };
  }
  if (s === "returned") return { color: "gray", text: "Everything issued on this document came back into stock." };
  return null;
};

/**
 * Material Issue document page (UI standard §3): /admin/inventory/material-issue/:id. One URL per issue: a
 * draft opens its editor with "Edit", returns go through the existing return screen, and every other action
 * lives in the sticky head and keeps the user on the document.
 */
export default function MaterialIssueDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { showSuccess, showError } = useCustomToast();
  // Option labels (item types, return destinations) come from the server, never typed here
  const { labelOf } = useInventoryEnums();

  // Keys exactly as main:backend/modules/inventory/routes/materialIssue.routes.js checks them
  const can = {
    create: hasPermission("materialIssue_create"),
    update: hasPermission("materialIssue_update"),
    issue: hasPermission("materialIssue_issue"),
    cancel: hasPermission("materialIssue_cancel"),
    // The floor confirms what arrived: production's right, or the store's
    receive: hasPermission("materialIssue_issue") || hasPermission("jobcardgenerate_update"),
  };

  // ---------------------------------------------------------------- data
  const docQuery = useFormDocQuery({ entity: qk.inventory.issue, id, fetchFn: materialIssueService.getById, onError: () => {} });
  const issue = docQuery.data || null;
  const status = issue?.issueStatus || "draft";
  const docstatus = docstatusOf(issue, "issue");

  const stepView = useStepView({
    currentStep: getStepForStatus(status, "issue"),
    maxStep: 3,
    reachedStep: reachedStepOf("issue", issue),
    isCancelled: status === "cancelled",
    isCreate: false,
    loaded: !!issue,
    isDirty: false,
  });

  // ---------------------------------------------------------------- actions
  const act = useDocActions(qk.inventory.issue, id, "issue");
  const { amend, amending } = useAmend({ docType: "issue", amendFn: materialIssueService.amend, invalidate: "issue" });
  const [busyKey, setBusyKey] = useState(null);
  const [dialog, setDialog] = useState(null); // "cancel" | "cancelReturn"
  const [returnToCancel, setReturnToCancel] = useState(null); // a row of the returns table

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

  // POST /:id/issue: stock leaves the store (materialIssue_issue)
  const confirmIssue = () => run("issue", () => act(materialIssueService.confirmIssue, id), { success: ["Issued", `${issue?.issueNumber} issued; the stock was taken out`] }).catch(toastError("Could not issue"));
  // POST /:id/receive: the floor confirms what arrived; thrown so the dialog shows the server's message
  const receive = (body) => run("receive", () => act(materialIssueService.receive, id, body), {
    success: ["Receipt confirmed", body.items.some((x) => x.receivedQty < num(issue?.items?.[x.itemIndex]?.issuedQty) - num(issue?.items?.[x.itemIndex]?.returnedQty)) ? `${issue?.issueNumber}: what did not arrive went back to the store and stays open on the MR` : `${issue?.issueNumber}: everything arrived`],
    done: () => setDialog(null),
  });
  // POST /:id/cancel: a draft is simply cancelled; an issued one puts the stock back (refused after any return).
  // A failure is thrown so ReasonDialog shows the server's message inline.
  const cancel = (reason) => run("cancel", () => act(materialIssueService.cancel, id, { reason }), {
    success: () => ["Cancelled", status === "draft" ? `${issue?.issueNumber} was cancelled` : `${issue?.issueNumber} was cancelled; the material is back in stock`],
    done: () => setDialog(null),
  });
  // POST /:id/returns/:returnIndex/cancel: a return booked by mistake; its goods go out to the floor again (refused
  // once they were used). Thrown so ReasonDialog shows the server's message inline.
  const cancelReturn = (reason) => run("cancelReturn", () => act(materialIssueService.cancelReturn, id, returnToCancel.index, { reason }), {
    success: (r) => ["Return cancelled", r?.message || `Return ${returnToCancel.index + 1} was cancelled; the goods are on the floor again`],
    done: () => { setDialog(null); setReturnToCancel(null); },
  });

  // ---------------------------------------------------------------- head
  const editable = !!issue && docstatus === DOCSTATUS.DRAFT && status === "draft" && can.update;
  const canReturn = ["issued", "partially_returned"].includes(status) && can.issue;
  // backend cancel(): a draft, or an issued document with nothing returned and nothing sent to job work
  const canCancel = ["draft", "issued"].includes(status) && docstatus !== DOCSTATUS.CANCELLED && can.cancel
    && !(issue?.items || []).some((l) => num(l.returnedQty) > 0 || num(l.sentToJobWorkQty) > 0);

  let primaryAction = null;
  let secondaryAction = null;
  const actionsMenu = [];
  if (issue) {
    if (status === "draft" && can.issue) primaryAction = { label: "Issue", onClick: confirmIssue, isLoading: busyKey === "issue", shortcut: "mod+s" };
    if (canReturn) primaryAction = { label: "Record return…", onClick: () => navigate(`${BASE}/return/${id}`), shortcut: "mod+s" };
    if (issue.waitingReceipt && can.receive) primaryAction = { label: "Confirm receipt", onClick: () => setDialog("receive"), isLoading: busyKey === "receive", shortcut: "mod+s" };
    if (status === "cancelled" && can.create) primaryAction = { label: "Amend", onClick: () => amend(id), isLoading: amending, shortcut: "mod+s" };
    if (editable) secondaryAction = { label: "Edit", onClick: () => navigate(`${BASE}/edit/${id}`) };
    // A job's material issued (owner 2026-12-14, like inventory): the job goes on at the Shop Floor, one button on top;
    // Record return stays beside it
    const forJob = idOf(issue.jobCard);
    if (forJob && ["issued", "partially_returned"].includes(status) && !issue.waitingReceipt) {
      if (canReturn && !secondaryAction) secondaryAction = primaryAction;
      else if (canReturn) actionsMenu.push(primaryAction);
      primaryAction = { label: "Open on Shop Floor", onClick: () => navigate(`/admin/manufacturing/shop-floor/${forJob}`) };
    }
    // The Pick List is a page link: in the connections panel, never in this menu (owner 2026-11-17: no menus of page links)
    if (canCancel) actionsMenu.push({ label: "Cancel…", onClick: () => setDialog("cancel"), danger: true });
  }

  const notice = issueNotice(issue, { canIssue: can.issue, canReturn });

  // ---------------------------------------------------------------- fields
  const amendedFrom = amendedFromOf(issue, "issue");
  const mr = issue?.materialRequisition && typeof issue.materialRequisition === "object" ? issue.materialRequisition : null;
  const mrId = idOf(issue?.materialRequisition);
  const jobCardId = idOf(issue?.jobCard);
  const jobCardNumber = jobCardNumberOf(issue?.jobCard);
  const link = (to, label) => <Link as={RouterLink} to={to} textDecoration="underline">{label}</Link>;
  const headerColumns = issue ? [
    [
      { name: "materialRequisition", label: "Material Requisition", display: mrId ? link(viewUrlOf("mr", mrId), mr?.requisitionNo || "Open") : null },
      { name: "jobCard", label: "Job Card", display: jobCardId ? link(`${JOB_CARD_BASE}/${jobCardId}`, jobCardNumber || "Open") : jobCardNumber || null },
      { name: "amendedFrom", label: "Amended from", display: amendedFrom ? link(docUrlOf("issue", amendedFrom.id), amendedFrom.number) : null },
    ],
    [
      { name: "issueDate", label: "Issue date", value: formatDate(issue.issueDate) },
      { name: "issueType", label: "Issue type", value: labelOf("issueTypes", issue.issueType) },
      { name: "issuedTo", label: "Issued to", value: nameOf(issue.issuedTo) },
      { name: "operator", label: "Operator", value: nameOf(issue.operator) },
      { name: "department", label: "Department", value: issue.department?.name || "" },
    ],
    [
      { name: "remarks", label: "Remarks", value: remarksWithoutCancel(issue), type: "textarea" },
    ],
  ] : [];

  const items = issue?.items || [];
  const issuedYet = docstatus !== DOCSTATUS.DRAFT; // quantities actually left stock
  const itemColumns = [
    { key: "item", label: "Item", render: (l) => (
      <Box>
        <Text fontSize="sm" color="fg.default">{l.itemName}</Text>
        {(l.specification || l.itemType) && <Text fontSize="xs" color="fg.subtle">{[labelOf("itemTypes", l.itemType), l.specification].filter(Boolean).join(" · ")}</Text>}
      </Box>
    ) },
    { key: "requestedQty", label: "Requested", align: "right", render: (l) => (num(l.requestedQty) ? formatQty(l.requestedQty, l.unit) : "—") },
    // A line in another unit than the stock (Ream vs Sheets, B8) also shows what it takes from stock
    { key: "issuedQty", label: issuedYet ? "Issued" : "To issue", align: "right", render: (l) => (
      <Box>
        <Text fontSize="sm">{formatQty(l.issuedQty, l.unit)}</Text>
        {stockHint(l.issuedQty, l) && <Text fontSize="xs" color="fg.subtle">{stockHint(l.issuedQty, l)}</Text>}
      </Box>
    ) },
    { key: "receivedQty", label: "Arrived", align: "right", hidden: !items.some((l) => l.receivedQty !== null && l.receivedQty !== undefined), render: (l) => (l.receivedQty === null || l.receivedQty === undefined ? "—" : formatQty(l.receivedQty, l.unit)) },
    { key: "returnedQty", label: "Returned", align: "right", hidden: !items.some((l) => num(l.returnedQty) > 0), render: (l) => (num(l.returnedQty) ? formatQty(l.returnedQty, l.unit) : "—") },
    { key: "consumedQty", label: "Net", align: "right", hidden: !issuedYet, render: (l) => formatQty(Math.max(0, num(l.issuedQty) - num(l.returnedQty)), l.unit) },
    { key: "batch", label: "Batch", render: (l) => l.batchNumber || "—" },
    { key: "fromLocation", label: "From", render: (l) => (
      <Box>
        <Text fontSize="sm">{l.locationName || l.fromLocation?.fullName || l.fromLocation?.name || "—"}</Text>
        {(l.stockAllocations || []).length > 1 && (
          <Text fontSize="xs" color="fg.subtle">
            {l.stockAllocations.map((a) => `${formatQty(a.quantity, l.stockUom || l.unit)}${num(a.returnedQty) ? ` (${formatNumber(a.returnedQty)} back)` : ""}`).join(" + ")} from {l.stockAllocations.length} lots
          </Text>
        )}
      </Box>
    ) },
    // A draft carries the lot's rate when it was made; the issue costs what the ledger booked when it is posted
    { key: "rate", label: issuedYet ? "Rate" : "Estimated rate (until posted)", align: "right", render: (l) => (stockHint(l.issuedQty, l) ? `${formatRate(l.rate)} / ${l.stockUom}` : formatRate(l.rate)) },
    { key: "amount", label: issuedYet ? "Amount" : "Estimated amount", align: "right", render: (l) => money(l.amount) },
  ];

  // Returns, newest first, each with the line it belongs to
  const returns = [...(issue?.returns || [])]
    .map((r, i) => ({ ...r, key: r._id || i, index: i, line: items[r.itemIndex] }))
    .sort((x, y) => new Date(y.returnDate) - new Date(x.returnDate));
  // A cancelled return stays in the list, struck through, with why it was cancelled
  const struck = (r, text) => (r.cancelled ? <Text as="span" textDecoration="line-through" color="fg.subtle">{text}</Text> : text);
  const canCancelReturns = ["issued", "partially_returned", "returned"].includes(status) && can.cancel;
  const returnColumns = [
    { key: "returnDate", label: "Date", render: (r) => struck(r, formatDate(r.returnDate)) },
    { key: "item", label: "Item", render: (r) => struck(r, r.line?.itemName || `Line ${r.itemIndex + 1}`) },
    { key: "returnedQty", label: "Returned", align: "right", render: (r) => struck(r, formatQty(r.returnedQty, r.line?.unit)) },
    // The server does not store the destination on the return entry yet; shown when it does
    { key: "returnTo", label: "To", hidden: !returns.some((r) => r.returnTo), render: (r) => labelOf("issueReturnTargets", r.returnTo) || "—" },
    { key: "returnedBy", label: "By", hidden: !returns.some((r) => nameOf(r.returnedBy)), render: (r) => nameOf(r.returnedBy) || "—" },
    { key: "reason", label: "Reason", render: (r) => (r.cancelled ? (
      <Box>
        {struck(r, r.reason || "—")}
        <Text fontSize="xs" color="indicator.red.fg">Cancelled{r.cancelledAt ? ` on ${formatDate(r.cancelledAt)}` : ""}{r.cancelReason ? `: ${r.cancelReason}` : ""}</Text>
      </Box>
    ) : r.reason || "—") },
    { key: "actions", label: "", align: "right", hidden: !canCancelReturns || !returns.some((r) => !r.cancelled), render: (r) => (!r.cancelled ? (
      <Button size="xs" variant="ghost" colorScheme="red" aria-label={`Cancel return ${r.index + 1}`} onClick={() => { setReturnToCancel(r); setDialog("cancelReturn"); }}>
        Cancel return…
      </Button>
    ) : null) },
  ];

  const details = issue && (
    <>
      <FieldSection>
        <FieldGrid mode="read" columns={headerColumns} />
      </FieldSection>
      <FieldSection label={`Items (${items.length})`} id="issue-items">
        <ItemsGrid mode="read" columns={itemColumns} rows={items} emptyText="No lines" />
        {num(issue.totalAmount) > 0 && (
          <Flex justify="flex-end" mt={3}>
            <Box minW="220px" bg="gray.50" border="1px solid" borderColor="gray.100" borderRadius="md" px={3} py={2}>
              <Flex justify="space-between" fontSize="sm">
                <Text color="gray.500">Total value</Text>
                <Text fontWeight="medium" color="gray.800" sx={{ fontVariantNumeric: "tabular-nums" }}>{money(issue.totalAmount)}</Text>
              </Flex>
            </Box>
          </Flex>
        )}
      </FieldSection>
      <FieldSection label={`Returns (${returns.length})`} hidden={returns.length === 0} id="issue-returns">
        <ItemsGrid mode="read" columns={returnColumns} rows={returns} rowKey={(r) => r.key} emptyText="No returns" />
      </FieldSection>
    </>
  );

  // ---------------------------------------------------------------- connections (side panel)
  const transactions = (issue?.inventoryTransactions || []).map((t) => (typeof t === "object" ? t : { _id: t }));
  const connections = issue && (
    <ConnectionsPanel variant="side" groups={[
      { label: "Source", items: [
        { label: "Material Requisition", count: mrId ? 1 : 0, docs: mrId ? [{ label: mr?.requisitionNo || "Open", to: viewUrlOf("mr", mrId) }] : [] },
        { label: "Job Card", count: jobCardId ? 1 : 0, docs: jobCardId ? [{ label: jobCardNumber || "Open", to: `${JOB_CARD_BASE}/${jobCardId}` }] : [] },
        // A job's draft: where to pick each material from, for the store's walk (owner 2026-11-17)
        ...(status === "draft" && jobCardId ? [{ label: "Pick List", count: 1, docs: [{ label: "Where to pick each material", to: `/admin/manufacturing/jobs/${jobCardId}/pick-list` }] }] : []),
      ] },
      { label: "Stock", items: [
        // Issued: each item's page in Stock Balance (its movements, this issue's included)
        { label: "Stock movements", count: transactions.length ? stockItemDocs(issue.items).length : 0, docs: transactions.length ? stockItemDocs(issue.items) : [] },
      ] },
    ]} />
  );

  const tabs = issue ? [
    { key: "details", label: "Details", content: details },
  ] : [];

  // ---------------------------------------------------------------- side panel
  const lastReturn = returns[0];
  const meta = issue ? [
    { key: "created", text: `Created by ${nameOf(issue.createdBy) || "someone"}`, at: issue.createdAt },
    issue.issuedAt && { key: "issued", text: `Issued by ${nameOf(issue.issuedBy) || "someone"}${nameOf(issue.issuedTo) ? ` to ${nameOf(issue.issuedTo)}` : ""}`, at: issue.issuedAt },
    issue.receivedAt && { key: "received", text: `Receipt confirmed by ${nameOf(issue.receivedBy) || "someone"}`, at: issue.receivedAt, comment: issue.receiveNote || undefined },
    lastReturn && { key: "returned", text: returns.length === 1 ? "Return recorded" : `Last of ${returns.length} returns recorded`, at: lastReturn.returnDate, comment: lastReturn.reason },
    status === "cancelled" && { key: "cancelled", text: "Cancelled", at: issue.updatedAt, comment: cancelReasonOf(issue) },
    issue.updatedAt && status !== "cancelled" && Math.abs(new Date(issue.updatedAt) - new Date(issue.createdAt)) > 10000 && { key: "edited", text: "Last changed", at: issue.updatedAt },
  ].filter(Boolean) : [];
  const sidePanelShown = useBreakpointValue({ base: false, lg: true }, { ssr: false });

  const dialogProps = useMemo(() => ({
    cancel: status === "draft"
      ? { title: `Cancel ${issue?.issueNumber}?`, prompt: "This draft is cancelled and becomes read-only. Nothing has left stock. This cannot be undone.", placeholder: "Reason (optional)", confirmLabel: "Cancel document", closeLabel: "Keep", colorScheme: "red", minLength: 0, onConfirm: cancel }
      : { title: `Cancel ${issue?.issueNumber}?`, prompt: "Everything issued on this document goes back into the lots it came from and the issue becomes read-only. This cannot be undone. An issue with material already returned (cancel its returns first), or sent to job work, cannot be cancelled.", placeholder: "Why is it cancelled? (at least 5 characters)", confirmLabel: "Cancel document", closeLabel: "Keep", colorScheme: "red", minLength: 5, onConfirm: cancel },
    cancelReturn: {
      title: `Cancel return ${(returnToCancel?.index ?? 0) + 1} of ${issue?.issueNumber}?`,
      prompt: `${formatQty(returnToCancel?.returnedQty, returnToCancel?.line?.unit)} of ${returnToCancel?.line?.itemName || "the item"} go out to the floor again, as if it had not come back. Refused once those goods were used.`,
      placeholder: "Why is it cancelled? (at least 5 characters)", confirmLabel: "Cancel return", closeLabel: "Keep", colorScheme: "red", minLength: 5, onConfirm: cancelReturn,
    },
  }), [issue?.issueNumber, status, returnToCancel]); // eslint-disable-line react-hooks/exhaustive-deps
  const current = dialog ? dialogProps[dialog] : null;

  // ---------------------------------------------------------------- render
  if (!issue) {
    const notFound = docQuery.query?.isError;
    return (
      <Center minH="240px" flexDirection="column" gap={3}>
        {notFound ? (
          <>
            <Text fontSize="sm" color="fg.muted">{getErrorMessage(docQuery.query.error, "Material Issue not found.")}</Text>
            <Button size="sm" variant="secondary" onClick={() => navigate(BASE)}>Back to Material Issues</Button>
          </>
        ) : <Spinner size="md" color="fg.subtle" />}
      </Center>
    );
  }

  const subtitle = [nameOf(issue.issuedTo), jobCardNumber, mr?.requisitionNo].filter(Boolean).join(" · ");

  return (
    <>
      <DocPage
        title={issue.issueNumber}
        subtitle={subtitle}
        indicator={<StatusIndicator docType="issue" doc={issue} size="md" />}
        primaryAction={primaryAction}
        secondaryAction={secondaryAction}
        actionsMenu={actionsMenu}
        busy={!!busyKey || amending}
        notice={notice}
        stepBar={<StepBar stepView={stepView} docType="issue" currentStatus={status} steps={displayStepsFor("issue", status)} doc={issue} />}
        tabs={tabs}
        meta={meta}
        sideBelow={connections}
        activity={<ActivityFeed docType="issue" docId={id} queryKey={[...qk.inventory.issue.detail(id), "activity"]} hideTypes={sidePanelShown ? HIDDEN_WITH_SIDE_PANEL : undefined} />}
      />

      <ReceiveDialog issue={issue} isOpen={dialog === "receive"} busy={busyKey === "receive"} onClose={() => { if (!busyKey) setDialog(null); }} onConfirm={receive} />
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
          onClose={() => { if (!busyKey) { setDialog(null); setReturnToCancel(null); } }}
        />
      )}
    </>
  );
}

const HIDDEN_WITH_SIDE_PANEL = ["created", "edited"];
