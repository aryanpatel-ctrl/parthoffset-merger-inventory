import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link as RouterLink, useNavigate, useParams } from "react-router-dom";
import { Box, Button, Center, Flex, Link, Spinner, Text, useBreakpointValue } from "@chakra-ui/react";
import { qk, useFormDocQuery, useDocActions, getErrorMessage } from "../../../api/query";
import { stockAdjustmentService, inventorySettingsService } from "../../../api/services/inventoryModule.service";
import { useUser } from "../../../Admin/context/UserContext";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import {
  DocPage, StatusIndicator, FieldSection, FieldGrid, ItemsGrid, ConnectionsPanel, ActivityFeed,
  formatDate, formatNumber, formatMoney, formatRate,
} from "../../../shared/doc";
import { ReasonDialog, StepBar } from "../components";
import useStepView from "../hooks/useStepView";
import { getStepForStatus, reachedStepOf, displayStepsFor } from "../utils/stepView.js";
import { amendedFromOf, docUrlOf, isCancelledDoc } from "../utils/docLifecycle";
import { stockItemDocs } from "../utils/stockMovement";
import { useAmend } from "../utils/useAmend";
import useInventoryEnums from "../hooks/useInventoryEnums";

const BASE = "/admin/inventory/stock-adjustment";
const money = formatMoney;
const nameOf = (u) => (u && typeof u === "object" ? u.name || u.userName || u.email : "") || "";
/** "+120" / "−30" (a real minus sign, not a hyphen) */
const signed = (n) => {
  const v = Number(n) || 0;
  if (v < 0) return `−${formatNumber(Math.abs(v))}`;
  return `+${formatNumber(v)}`;
};
const signColor = (n) => (Number(n) < 0 ? "red.600" : Number(n) > 0 ? "green.600" : undefined);

/**
 * What the lines add up to, each unit on its own ("+4,000 Sheets, +64 Kg, −30 Kg"; ERP deep dive 2026-12-22: 4,000 Sheets
 * and 64 Kg are not "+4,064")
 */
const qtyChangeOf = (items = []) => {
  const byUnit = new Map();
  for (const l of items) {
    const q = Number(l.adjustmentQty) || 0;
    if (!q) continue;
    const u = l.unit || "";
    const t = byUnit.get(u) ?? { up: 0, down: 0 };
    if (q > 0) t.up += q; else t.down -= q;
    byUnit.set(u, t);
  }
  const parts = [];
  for (const [u, t] of byUnit) {
    if (t.up) parts.push(`${signed(t.up)}${u ? ` ${u}` : ""}`);
    if (t.down) parts.push(`${signed(-t.down)}${u ? ` ${u}` : ""}`);
  }
  return { text: parts.join(", ") || "0" };
};

/**
 * Notice line of a stock adjustment (UI standard §3.2): one sentence that says where it stands and what is
 * expected next.
 */
const adjustmentNotice = (adj, { canApprove, canPost, canEdit, canCancel, ownBlocked, ownRight }) => {
  if (!adj) return null;
  const s = adj.adjustmentStatus;
  const by = (u) => (nameOf(u) ? ` by ${nameOf(u)}` : "");
  if (s === "cancelled") {
    const reason = String(adj.remarks || "").split("\n").find((l) => /^Cancelled: /.test(l));
    return { color: "red", text: `Cancelled${reason ? ` (${reason.replace(/^Cancelled: /, "")})` : ""}. Nothing of it is in stock; amend it to make a corrected one.` };
  }
  if (s === "rejected") {
    const reason = adj.rejectionReason ? `: "${adj.rejectionReason}"` : "";
    const next = canCancel ? " It cannot be changed or submitted again: cancel it, then amend the cancelled one to correct it." : " It cannot be changed or submitted again.";
    return { color: "red", text: `Rejected${by(adj.rejectedBy)}${adj.rejectedAt ? ` on ${formatDate(adj.rejectedAt)}` : ""}${reason}.${next}` };
  }
  if (s === "draft") {
    const approvalHint = adj.requiresApproval
      ? ` Its value (${money(adj.totalValue)}) is above the approval limit of ${money(adj.approvalThreshold)}, so it will need approval.`
      : " Its value is within the approval limit, so submitting approves it at once.";
    return { color: "blue", text: canEdit ? `Draft. Check the lines, then submit it.${approvalHint}` : `Draft, waiting to be submitted.${approvalHint}` };
  }
  if (s === "pending_approval") {
    const why = ` Needs approval: its value (${money(adj.totalValue)}) is above the limit of ${money(adj.approvalThreshold)}.`;
    // The creator approves it only with the own right (by role, user decision 2026-10-25)
    if (ownBlocked) return { color: "orange", text: `Waiting for approval.${why} You created it: only a role with '${ownRight}' may approve it. Ask another approver, or log in as one.` };
    return { color: "orange", text: canApprove ? `Waiting for your approval.${why}` : `Waiting for approval.${why}` };
  }
  if (s === "approved") {
    return { color: "blue", text: canPost ? "Approved. Post it to change the stock." : "Approved, not posted to stock yet." };
  }
  if (s === "posted") {
    const change = qtyChangeOf(adj.items);
    return { color: "green", text: `Posted${adj.postedAt ? ` on ${formatDate(adj.postedAt)}` : ""}${by(adj.postedBy)}; stock changed by ${change.text} worth ${money(adj.totalValue)}.` };
  }
  return null;
};

/**
 * Stock Adjustment document page (UI standard §3): /admin/inventory/stock-adjustment/:id. One URL per
 * adjustment: a draft opens its editor with "Edit"; every workflow action (submit, approve, reject, post,
 * cancel, amend) lives in the sticky head and keeps the user on the document. The classic form is still used
 * to create and to edit the lines of a draft.
 */
export default function StockAdjustmentDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { showSuccess, showError } = useCustomToast();
  // Type, reason and item-type labels come from the server, never typed here
  const { labelOf } = useInventoryEnums();

  // Same permissions the server checks (routes/stockAdjustment.routes.js): submit / cancel _update,
  // approve / reject _approve, post _post (a posted one also needs _post to cancel), amend _create
  const can = {
    create: hasPermission("stockAdjustment_create"),
    update: hasPermission("stockAdjustment_update"),
    approve: hasPermission("stockAdjustment_approve"),
    post: hasPermission("stockAdjustment_post"),
  };

  // ---------------------------------------------------------------- data
  const docQuery = useFormDocQuery({ entity: qk.inventory.adjustment, id, fetchFn: stockAdjustmentService.getById, onError: () => {} });
  const adj = docQuery.data || null;
  const status = adj?.adjustmentStatus || "draft";

  // Whoever created it approves it only with the own right "Approve own adjustment" (stockAdjustment_approveOwn; Super
  // Admin holds it); the approval rules say which own rights the signed-in user holds, the server checks again
  const { user, isSuperAdmin } = useUser() || {};
  const createdByMe = !!adj && !!user?._id && String(adj.createdBy?._id || adj.createdBy || "") === String(user._id);
  const approvalRules = useQuery({
    queryKey: ["inventory", "settings", "approval-rules"],
    queryFn: async ({ signal }) => (await inventorySettingsService.getApprovalRules({ signal }))?.data ?? null,
    enabled: status === "pending_approval" && can.approve && createdByMe && !isSuperAdmin,
    staleTime: 60 * 1000,
    retry: false,
    meta: { silent: true },
  });
  const ownAdjustmentRight = approvalRules.data?.ownRightLabels?.adjustment || "Approve own adjustment";
  const ownBlocked = createdByMe && !isSuperAdmin && !approvalRules.data?.ownRights?.adjustment;
  // Posted to stock (also when cancelled afterwards): the lines show the ledger's figures, not estimates
  const postedYet = !!adj?.postedToInventory || (adj?.items || []).some((l) => l.transactionId);
  const cancelled = isCancelledDoc(adj, "adjustment");

  const stepView = useStepView({
    currentStep: getStepForStatus(status, "adjustment"),
    maxStep: 4,
    reachedStep: reachedStepOf("adjustment", adj),
    isCancelled: status === "cancelled",
    isCreate: false,
    loaded: !!adj,
    isDirty: false,
  });

  // ---------------------------------------------------------------- actions
  const act = useDocActions(qk.inventory.adjustment, id, "adjustment");
  const { amend, amending } = useAmend({ docType: "adjustment", amendFn: stockAdjustmentService.amend, invalidate: "adjustment" });
  const [busyKey, setBusyKey] = useState(null);
  const [dialog, setDialog] = useState(null); // "reject" | "cancel"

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
  const number = adj?.adjustmentNumber;

  // Submit: within the approval limit the server approves it at once, else it waits for approval
  const submit = () => run("submit", () => act(stockAdjustmentService.submit, id), {
    success: (r) => (r?.data?.adjustmentStatus === "approved"
      ? ["Approved", `${number} is within the approval limit and is approved. Post it to change the stock.`]
      : ["Submitted", `${number} is waiting for approval.`]),
  }).catch(toastError("Could not submit"));
  const approve = () => run("approve", () => act(stockAdjustmentService.approve, id), { success: ["Approved", `${number} is approved. Post it to change the stock.`] }).catch(toastError("Could not approve"));
  const reject = (reason) => run("reject", () => act(stockAdjustmentService.reject, id, { reason }), { success: ["Rejected", `${number} was rejected.`], done: () => setDialog(null) });
  const post = () => run("post", () => act(stockAdjustmentService.post, id), { success: (r) => ["Posted", r?.message || `${number} is posted; the stock is changed.`] }).catch(toastError("Could not post"));
  const cancel = (reason) => run("cancel", () => act(stockAdjustmentService.cancel, id, { reason }), {
    success: (r) => ["Cancelled", r?.message || (status === "posted" ? `${number} was cancelled; its stock change was reversed.` : `${number} was cancelled.`)],
    done: () => setDialog(null),
  });

  // ---------------------------------------------------------------- head
  // Only a draft can be edited (the server refuses the rest); a rejected adjustment cannot go back to draft
  const editable = !!adj && status === "draft" && can.update;
  // Cancel: before posting needs _update (draft, pending approval, approved, rejected); posted also needs _post
  const canCancel = !!adj && !cancelled && (status === "posted" ? can.update && can.post : ["draft", "pending_approval", "approved", "rejected"].includes(status) && can.update);

  let primaryAction = null;
  let secondaryAction = null;
  const actionsMenu = [];
  if (adj) {
    if (status === "draft" && can.update) primaryAction = { label: "Submit", onClick: submit, isLoading: busyKey === "submit", shortcut: "mod+s" };
    if (status === "approved" && can.post) primaryAction = { label: "Post to stock", onClick: post, isLoading: busyKey === "post", shortcut: "mod+s" };
    if (cancelled && can.create) primaryAction = { label: "Amend", onClick: () => amend(id), isLoading: amending, shortcut: "mod+s" };
    if (editable) secondaryAction = { label: "Edit", onClick: () => navigate(`${BASE}/edit/${id}`) };

    if (status === "pending_approval" && can.approve) {
      if (!ownBlocked) actionsMenu.push({ label: "Approve", onClick: approve });
      actionsMenu.push({ label: "Reject…", onClick: () => setDialog("reject"), danger: true });
    }
    if (canCancel) actionsMenu.push({ label: "Cancel…", onClick: () => setDialog("cancel"), danger: true });
  }

  const notice = adjustmentNotice(adj, { canApprove: can.approve, canPost: can.post, canEdit: editable, canCancel, ownBlocked: status === "pending_approval" && can.approve && ownBlocked, ownRight: ownAdjustmentRight });

  // ---------------------------------------------------------------- fields
  const amendedFrom = amendedFromOf(adj, "adjustment");
  const audit = adj?.inventoryAudit && typeof adj.inventoryAudit === "object" ? adj.inventoryAudit : null;
  const auditId = audit ? audit._id : adj?.inventoryAudit || null;
  // There is no inventory audit page yet: the audit is shown by its number (or id) as plain text
  const auditLabel = audit ? audit.auditNumber || String(audit._id) : auditId ? String(auditId) : "";
  const link = (to, label) => <Link as={RouterLink} to={to} textDecoration="underline">{label}</Link>;
  const approvalText = adj ? (adj.requiresApproval
    ? `Required (value ${money(adj.totalValue)} above ${money(adj.approvalThreshold)})${adj.approvedAt ? ` · approved by ${nameOf(adj.approvedBy) || "the approver"} on ${formatDate(adj.approvedAt)}` : ""}`
    : `Not required (within ${money(adj.approvalThreshold)})${adj.approvedAt ? ` · approved on submit, ${formatDate(adj.approvedAt)}` : ""}`) : "";
  const headerColumns = adj ? [
    [
      { name: "adjustmentDate", label: "Posting Date", value: formatDate(adj.adjustmentDate) },
      { name: "adjustmentType", label: "Type", value: labelOf("adjustmentTypes", adj.adjustmentType) },
      { name: "reasonCode", label: "Reason", value: labelOf("adjustmentReasons", adj.reasonCode) },
      { name: "reasonDescription", label: "Reason details", value: adj.reasonDescription },
    ],
    [
      { name: "inventoryAudit", label: "Inventory audit", value: auditLabel ? `${auditLabel}${audit?.auditDate ? ` · ${formatDate(audit.auditDate)}` : ""}` : "" },
      { name: "approval", label: "Approval", value: adj.approvalThreshold !== undefined && adj.approvalThreshold !== null ? approvalText : "" },
      { name: "rejectionReason", label: "Rejected because", value: status === "rejected" ? adj.rejectionReason : "" },
      { name: "amendedFrom", label: "Amended from", display: amendedFrom ? link(docUrlOf("adjustment", amendedFrom.id), amendedFrom.number) : null },
    ],
  ] : [];

  const items = adj?.items || [];
  const itemColumns = [
    { key: "item", label: "Item", render: (l) => (
      <Box>
        <Text fontSize="sm" color="fg.default">{l.itemName}</Text>
        {(l.specification || l.itemCode || l.itemType) && (
          <Text fontSize="xs" color="fg.subtle">{[l.specification, l.itemCode, labelOf("itemTypes", l.itemType)].filter(Boolean).join(" · ")}</Text>
        )}
      </Box>
    ) },
    { key: "location", label: "Location", render: (l) => l.locationName || l.location?.fullName || l.location?.locationCode || "—" },
    { key: "batch", label: "Batch", render: (l) => l.batchNumber || "—" },
    // Posted: the lot's stock before / after its ledger row, the rate and value the ledger booked. A draft: estimates
    // from when it was made (a receipt since moves them)
    { key: "systemQty", label: postedYet ? "System qty (at posting)" : "System qty (when drafted)", align: "right", render: (l) => (
      <Box>
        <Text fontSize="sm">{formatNumber(l.systemQty || 0)}</Text>
        {l.pendingReceiptQty > 0 && <Text fontSize="xs" color="fg.subtle">+{formatNumber(l.pendingReceiptQty)} on open GRNs</Text>}
      </Box>
    ) },
    { key: "adjustmentQty", label: "Adjustment", align: "right", render: (l) => <Text as="span" fontSize="sm" fontWeight="medium" color={signColor(l.adjustmentQty)}>{signed(l.adjustmentQty)}</Text> },
    { key: "newQty", label: "New qty", align: "right", render: (l) => formatNumber(l.newQty ?? (Number(l.systemQty) || 0) + (Number(l.adjustmentQty) || 0)) },
    { key: "unit", label: "Unit", render: (l) => l.unit || "—" },
    { key: "rate", label: postedYet ? "Rate" : "Estimated rate (until posted)", align: "right", render: (l) => formatRate(l.rate) },
    { key: "value", label: postedYet ? "Value" : "Estimated value", align: "right", render: (l) => money(l.value) },
    { key: "remarks", label: "Remarks", render: (l) => l.remarks || "—" },
  ];

  const details = adj && (
    <>
      <FieldSection>
        <FieldGrid mode="read" columns={headerColumns} />
      </FieldSection>
      <FieldSection label={`Items (${items.length})`} id="adjustment-items">
        <ItemsGrid mode="read" columns={itemColumns} rows={items} emptyText="No lines" />
        <Flex justify="flex-end" mt={3}>
          <Box minW="220px" borderTop="1px solid" borderColor="border.default" pt={2}>
            <Flex justify="space-between" gap={6}>
              <Text fontSize="sm" color="fg.muted">Total value</Text>
              <Text fontSize="sm" fontWeight="medium" sx={{ fontVariantNumeric: "tabular-nums" }}>{money(adj.totalValue)}</Text>
            </Flex>
          </Box>
        </Flex>
      </FieldSection>
      <FieldSection label="Remarks" hidden={!adj.remarks}>
        <FieldGrid mode="read" columns={[[{ name: "remarks", label: "Remarks", value: adj.remarks, type: "textarea" }]]} />
      </FieldSection>
    </>
  );

  // ---------------------------------------------------------------- connections (side panel)
  const connections = adj && (
    <ConnectionsPanel variant="side" groups={[
      auditId && { label: "Source", items: [
        { label: "Inventory Audit", count: 1, docs: [{ label: auditLabel || "Audit" }] },
      ] },
      status === "posted" && { label: "Stock", items: [
        // Posted: each item's page in Stock Balance (its movements, this adjustment's included)
        { label: "Stock movements", count: stockItemDocs(items).length, docs: stockItemDocs(items) },
      ] },
    ].filter(Boolean)} />
  );
  const hasConnections = !!auditId || status === "posted";
  // Nothing linked yet: the side panel still says where its stock transactions will show
  const sideConnections = adj && (hasConnections ? connections : (
    <Box as="section" aria-label="Connections">
      <Text fontSize="xs" fontWeight="semibold" color="#4C585B" mb={2}>Connections</Text>
      <Text fontSize="sm" color="fg.subtle">Nothing is linked to this adjustment yet. Its stock transactions appear here once it is posted.</Text>
    </Box>
  ));

  const tabs = adj ? [
    { key: "details", label: "Details", content: details },
  ] : [];

  // ---------------------------------------------------------------- side panel
  const meta = adj ? [
    { key: "created", text: `Created by ${nameOf(adj.createdBy) || "someone"}`, at: adj.createdAt },
    adj.approvedAt && { key: "approved", text: adj.requiresApproval ? `Approved by ${nameOf(adj.approvedBy) || "the approver"}` : "Approved on submit (within the approval limit)", at: adj.approvedAt },
    adj.rejectedAt && { key: "rejected", text: `Rejected by ${nameOf(adj.rejectedBy) || "the approver"}`, at: adj.rejectedAt, comment: adj.rejectionReason },
    adj.postedAt && { key: "posted", text: `Posted to stock by ${nameOf(adj.postedBy) || "someone"}`, at: adj.postedAt },
    status === "cancelled" && adj.updatedAt && { key: "cancelled", text: "Cancelled", at: adj.updatedAt },
    adj.updatedAt && status !== "cancelled" && Math.abs(new Date(adj.updatedAt) - new Date(adj.createdAt)) > 10000 && { key: "edited", text: "Last changed", at: adj.updatedAt },
  ].filter(Boolean) : [];
  const sidePanelShown = useBreakpointValue({ base: false, lg: true }, { ssr: false });

  const dialogProps = useMemo(() => ({
    reject: { title: `Reject ${number}?`, prompt: "A rejected adjustment cannot be changed or submitted again; it can only be cancelled and amended.", placeholder: "Why is it rejected?", confirmLabel: "Reject", colorScheme: "red", minLength: 1, onConfirm: reject },
    cancel: status === "posted"
      ? { title: `Cancel ${number}?`, prompt: "The stock change this adjustment made is reversed (the opposite quantity is booked on every line) and the adjustment becomes read-only. Amend it afterwards to make a corrected one. Refused when stock it added was already issued or used.", placeholder: "Why is it cancelled? (at least 5 characters)", confirmLabel: "Cancel document", closeLabel: "Keep", colorScheme: "red", minLength: 5, onConfirm: cancel }
      : { title: `Cancel ${number}?`, prompt: "Nothing was posted to stock, so nothing is reversed. The adjustment becomes read-only; amend it afterwards to make a corrected one.", placeholder: "Reason (optional)", confirmLabel: "Cancel document", closeLabel: "Keep", colorScheme: "red", minLength: 0, onConfirm: cancel },
  }), [number, status]); // eslint-disable-line react-hooks/exhaustive-deps
  const current = dialog ? dialogProps[dialog] : null;

  // ---------------------------------------------------------------- render
  if (!adj) {
    const notFound = docQuery.query?.isError;
    return (
      <Center minH="240px" flexDirection="column" gap={3}>
        {notFound ? (
          <>
            <Text fontSize="sm" color="fg.muted">{getErrorMessage(docQuery.query.error, "Stock adjustment not found.")}</Text>
            <Button size="sm" variant="secondary" onClick={() => navigate(BASE)}>Back to Stock Reconciliations</Button>
          </>
        ) : <Spinner size="md" color="fg.subtle" />}
      </Center>
    );
  }

  const subtitle = [labelOf("adjustmentTypes", adj.adjustmentType), labelOf("adjustmentReasons", adj.reasonCode)].filter(Boolean).join(" · ");

  return (
    <>
      <DocPage
        title={adj.adjustmentNumber}
        subtitle={subtitle}
        indicator={<StatusIndicator docType="adjustment" doc={adj} size="md" />}
        primaryAction={primaryAction}
        secondaryAction={secondaryAction}
        actionsMenu={actionsMenu}
        busy={!!busyKey || amending}
        notice={notice}
        stepBar={<StepBar stepView={stepView} docType="adjustment" currentStatus={status} steps={displayStepsFor("adjustment", status)} doc={adj} />}
        tabs={tabs}
        meta={meta}
        sideBelow={sideConnections}
        activity={<ActivityFeed docType="adjustment" docId={id} queryKey={[...qk.inventory.adjustment.detail(id), "activity"]} hideTypes={sidePanelShown ? HIDDEN_WITH_SIDE_PANEL : undefined} />}
      />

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
    </>
  );
}

const HIDDEN_WITH_SIDE_PANEL = ["created", "edited"];
