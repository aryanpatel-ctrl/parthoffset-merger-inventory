import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link as RouterLink, useNavigate, useParams } from "react-router-dom";
import {
  Box, Button, Center, HStack, IconButton, Image, Input, Link, Select, Spinner, Text, Tooltip, VStack,
} from "@chakra-ui/react";
import { FiCheck, FiX, FiPaperclip, FiTrash2 } from "react-icons/fi";
import { qk, useFormDocQuery, useDocActions, getErrorMessage } from "../../../api/query";
import { grnService, purchaseReturnService, inventorySettingsService } from "../../../api/services/inventoryModule.service";
import { useUser } from "../../../Admin/context/UserContext";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { fileUpload } from "../../../Admin/utils/fileUpload";
import { getTodayForInput, formatDateForInput } from "../../../utils/dateHelpers";
import {
  DocPage, StatusIndicator, FieldSection, FieldGrid, ItemsGrid, ConnectionsPanel, ActivityFeed,
  formatDate, formatQty, formatNumber, indicatorForStatus,
} from "../../../shared/doc";
import { docUrlOf, viewUrlOf } from "../utils/docLifecycle";
import PalletRacks from "../pallets/PalletRacks";
import { acceptedSheets, isPaperLine } from "../pallets/sheets";
import useInventoryEnums from "../hooks/useInventoryEnums";
import AfterQcSection, { afterQcRowOf } from "../components/AfterQcSection";
import DocTimeline from "../../../shared/doc/DocTimeline";
import noImage from "../../../assets/noimage.png";

const BASE = "/admin/inventory/quality-check";
const photoUrl = import.meta.env.VITE_PHOTO_URL;
const nameOf = (u) => (u && typeof u === "object" ? u.name || u.userName || u.email : "") || "";
const idOf = (v) => (v && typeof v === "object" ? v._id : v) || null;
const num = (v) => parseFloat(v) || 0;

/** Line result from its quantities (the server works it out the same way): nothing rejected = passed */
const resultOf = (received, rejected) => {
  if (rejected <= 0) return "passed";
  return received - rejected > 0 ? "partial" : "failed";
};
// A result's words are Master › Reasons' (the enums' qcStatuses); its colour is the page's
const RESULT_COLOR = { passed: "indicator.green.fg", partial: "indicator.orange.fg", failed: "indicator.red.fg", pending: "fg.muted" };

/** Paper is checked in sheets, pallet by pallet (owner 2027-01-01); anything else in the unit it was bought in */
const inSheets = (l) => isPaperLine(l) && Number.isFinite(Number(l.countedSheets));
const unitOf = (l) => (inSheets(l) ? l.stockUom : l.unit);
const receivedOf = (l) => num(inSheets(l) ? l.countedSheets : l.receivedQty);
const rejectedOf = (l) => num(inSheets(l) ? (num(l.rejectedStockQty) > 0 && !(num(l.acceptedStockQty) > 0) ? l.countedSheets : l.rejectedStockQty) : l.rejectedQty);
const acceptedOf = (l) => num(inSheets(l) ? acceptedSheets(l) : l.acceptedQty);

/** The QC entry of a GRN as the page edits it: date, notes, attachments, rejected qty + reason per line */
const entryOf = (grn) => ({
  date: grn?.qualityCheckDate ? formatDateForInput(grn.qualityCheckDate) : getTodayForInput(),
  notes: grn?.qualityCheckNotes || "",
  attachments: grn?.attachments || [],
  lines: (grn?.items || []).map((l) => ({
    rejected: rejectedOf(l),
    code: l.rejectionReasonCode || "",
    reason: l.rejectionReason || "",
    remarks: l.qcRemarks || "",
  })),
});

/** Where the inspection stands and what comes next: one sentence (UI standard §3.2) */
const qcNotice = (grn, { canUpdate, canPost }) => {
  if (!grn) return null;
  const s = grn.grnStatus;
  const qcBy = nameOf(grn.qualityCheckedBy);
  const when = grn.qualityCheckDate ? ` on ${formatDate(grn.qualityCheckDate)}` : "";
  if (s === "draft") return { color: "gray", text: "Still a draft at the store: it comes here once it is sent for QC from the GRN." };
  if (s === "cancelled") return { color: "red", text: "The GRN was cancelled. Nothing from this receipt is in stock." };
  if (s === "pending_qc") {
    return { color: "orange", text: canUpdate ? "Inspect the goods: enter the rejected quantity of each line (the rest is accepted). Complete QC posts it to stock: accepted goods into stock, rejected goods to quarantine and a purchase return." : "Waiting for the quality check." };
  }
  // QC done but not in stock: the inspector may not post, or posting failed (e.g. the period is locked)
  if (s === "qc_passed") return { color: "orange", text: `QC done${when}${qcBy ? ` by ${qcBy}` : ""}, not posted to stock yet. ${canPost ? "Post it to stock: accepted goods go to stock, rejected goods to quarantine and a purchase return." : "Someone with the right to post to stock posts it."}` };
  if (s === "qc_failed") return { color: "red", text: `QC failed${when}${qcBy ? ` by ${qcBy}` : ""}: everything was rejected, not completed yet. ${canPost ? "Complete the GRN: nothing goes to stock and a purchase return is opened." : "Someone with the right to post completes it."}` };
  // Rejected goods the manager sent back for a retest (Material Review on the purchase return)
  if (s === "posted" && grn.retestPending) return { color: "orange", text: canUpdate ? "The manager sent part of the rejected goods back for a retest: re-check them and enter how much passed (kept into stock) and how much failed (returned to the supplier)." : "Part of the rejected goods is waiting for a retest." };
  // Rejected goods: what happened after QC (kept, retested, returned...), the QC result above stays as recorded
  // Posted: said by its status and the right panel; the notice only while its rejected goods still wait on something
  // (ERP deep dive 2026-12-22 §10.3: a headline only for what waits)
  if (s === "posted") return grn.afterQc?.open && grn.afterQc?.summary ? { color: "orange", text: `After QC: ${grn.afterQc.summary}` } : null;
  return null;
};

/**
 * Quality Check page of one GRN: /admin/inventory/quality-check/:id. The inspector enters accepted / rejected per
 * line here (with the rejection reason) or skips QC for a receipt that needs none; either posts the GRN to stock in
 * the same action (server: grn.service postAfterQc). Post to stock / Reset QC only show for a GRN whose QC is done
 * but not posted (the inspector may not post, or posting failed).
 */
export default function QualityCheckDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { showSuccess, showError, showWarning } = useCustomToast();
  const { labelOf, options: enumOptions } = useInventoryEnums();
  // Owner 2026-11-21: a reason needs a note when the Reasons master says so (never by its code)
  const needsNote = (code) => !!code && !!enumOptions("rejectionReasons").find((o) => o.value === code)?.needsNote;
  // The inspection (complete / skip / reset QC) is its own right, grn_qc (user decision 2026-10-24); like the server
  // (grn.routes QC_RIGHT), grn_update still allows it until the inspector roles are given grn_qc. Whoever received
  // the GRN is refused by the server anyway. The retest result: the server's rule (purchaseReturn.routes: grn_qc,
  // grn_update or purchaseReturn_resolve), so an inspector with only the QC right records it too
  const can = {
    qc: hasPermission("grn_qc") || hasPermission("grn_update"),
    retest: hasPermission("grn_qc") || hasPermission("grn_update") || hasPermission("purchaseReturn_resolve"),
    post: hasPermission("grn_post"),
  };

  const docQuery = useFormDocQuery({ entity: qk.inventory.grn, id, fetchFn: grnService.getById, onError: () => {} });
  const grn = docQuery.data || null;
  const status = grn?.grnStatus || "draft";
  const editing = status === "pending_qc" && can.qc;

  // The inspector is whoever records the QC (the server refuses another name): the person signed in. Whoever received
  // the GRN passes it only with the own right "QC own receipt" (grn_qcOwn, by role; user decision 2026-10-25);
  // Super Admin holds every right
  const { user, isSuperAdmin } = useUser() || {};
  const receivedByMe = !!grn && !!user?._id && [grn.createdBy, grn.receivedBy].some((p) => p && String(idOf(p)) === String(user._id));
  // The signed-in user's own rights, from the approval rules (any signed-in user may read them)
  const approvalRules = useQuery({
    queryKey: ["inventory", "settings", "approval-rules"],
    queryFn: async ({ signal }) => (await inventorySettingsService.getApprovalRules({ signal }))?.data ?? null,
    enabled: editing && receivedByMe && !isSuperAdmin,
    staleTime: 60 * 1000,
    retry: false,
    meta: { silent: true },
  });
  const receiverAllowed = !!approvalRules.data?.ownRights?.qc;
  const ownQcRight = approvalRules.data?.ownRightLabels?.qc || "QC own receipt";
  // While the rights load the button waits greyed (the server refuses anyway)
  const blockedAsReceiver = receivedByMe && !isSuperAdmin && !receiverAllowed;

  // The entry starts from the GRN and starts again whenever the GRN changes (another step, someone else's save)
  const [entry, setEntry] = useState(() => entryOf(null));
  const loadedRef = useRef("");
  useEffect(() => {
    if (!grn) return;
    const version = `${grn._id}:${grn.grnStatus}:${grn.__v}`;
    if (loadedRef.current === version) return;
    loadedRef.current = version;
    setEntry(entryOf(grn));
  }, [grn]);

  const items = grn?.items || [];
  const setLine = (i, patch) => setEntry((prev) => ({ ...prev, lines: prev.lines.map((l, k) => (k === i ? { ...l, ...patch } : l)) }));
  // Rejected stays between 0 and received; accepted is the rest. Nothing rejected: no reason to keep
  const setRejected = (i, value) => {
    const received = receivedOf(items[i]);
    const rejected = Math.min(Math.max(0, num(value)), received);
    // Some sheets of a pallet refused: they are damaged, unless the inspector says otherwise. A whole pallet asks why
    const damaged = inSheets(items[i]) && rejected < received ? enumOptions("rejectionReasons").find((o) => o.active !== false && /^physical_damage$/i.test(o.value))?.value : "";
    setEntry((prev) => ({ ...prev, lines: prev.lines.map((l, k) => (k !== i ? l : rejected > 0 ? { ...l, rejected, code: l.code || damaged || "" } : { ...l, rejected, code: "", reason: "" })) }));
  };

  // ---------------------------------------------------------------- actions
  const act = useDocActions(qk.inventory.grn, id, "grn");

  // Retest (Material Review): the purchase return holds what the manager sent back to QC; the inspector enters
  // passed (kept into stock) / failed (returned) for each line
  const retestPrId = grn?.retestPending ? String(grn.purchaseReturn?._id || grn.purchaseReturn || "") : "";
  const retestQuery = useQuery({
    queryKey: [...qk.inventory.purchaseReturn.detail(retestPrId || "none"), "retest"],
    queryFn: async ({ signal }) => (await purchaseReturnService.getById(retestPrId, { signal }))?.data ?? null,
    enabled: !!retestPrId,
  });
  const retestLines = (retestQuery.data?.items || []).filter((l) => (l.retestQty || 0) > 0);
  const [retest, setRetest] = useState({});
  const [retestNote, setRetestNote] = useState("");
  const setRetestValue = (lineId, field, value) => setRetest((prev) => ({ ...prev, [lineId]: { ...(prev[lineId] || {}), [field]: value } }));
  const recordRetest = async () => {
    const lines = retestLines.map((l) => {
      const v = retest[String(l._id)] || {};
      const passed = v.passed === "" || v.passed === undefined ? null : Number(v.passed);
      const failed = v.failed === "" || v.failed === undefined ? null : Number(v.failed);
      // One of the two is enough: the other is the rest of the retest quantity. Both blank: all passed, none failed
      // (what the placeholders show); the server wants passed + failed = the quantity re-tested
      const rest = (v) => Math.max(0, Math.round((l.retestQty - v) * 1e6) / 1e6);
      if (passed === null && failed === null) return { lineId: String(l._id), passed: l.retestQty, failed: 0 };
      return { lineId: String(l._id), passed: passed ?? rest(failed), failed: failed ?? rest(passed) };
    });
    setBusyKey("retest");
    try {
      const res = await act(purchaseReturnService.retestResult, retestPrId, { note: retestNote.trim(), lines });
      showSuccess("Retest recorded", res?.message);
      setRetest({});
      setRetestNote("");
      retestQuery.refetch();
    } catch (error) {
      showError("Could not record the retest", getErrorMessage(error, "Something went wrong"));
    } finally {
      setBusyKey(null);
    }
  };
  const [busyKey, setBusyKey] = useState(null);
  const [lineError, setLineError] = useState("");
  // After QC the server posts at once when it can: say what happened (in stock, or why not yet)
  const afterQc = (title) => (r) => {
    if (r?.data?.posted === false) {
      showWarning(`${title}, not posted to stock`, r.data.postError || "It waits to be posted to stock.");
      return null;
    }
    return ["Posted to stock", r?.message || `${grn?.grnNumber}: the goods are in stock`];
  };
  const run = async (key, fn, success) => {
    setBusyKey(key);
    try {
      const response = await fn();
      const message = typeof success === "function" ? success(response) : success;
      if (message) showSuccess(...message);
      return response;
    } catch (error) {
      // The title says which action failed
      showError({ complete: "QC not saved", reset: "QC not reset", post: "Not posted", retest: "Retest not saved" }[key] || "Could not save", getErrorMessage(error, "Something went wrong"));
      return null;
    } finally {
      setBusyKey(null);
    }
  };

  const completeQC = async () => {
    // A line with anything rejected needs its reason; a reason the Reasons master says needs a note needs the words too
    const missing = items.filter((_, i) => entry.lines[i]?.rejected > 0
      && (!entry.lines[i].code || (needsNote(entry.lines[i].code) && !entry.lines[i].reason.trim())));
    if (missing.length) {
      setLineError(`Choose the rejection reason for ${missing.map((l) => l.itemName).join(", ")}.`);
      return;
    }
    if (entry.date && entry.date > getTodayForInput()) {
      showWarning("Check the date", "The QC date cannot be in the future.");
      return;
    }
    setLineError("");
    await run("complete", async () => {
      // Photos / reports added during the inspection go with the QC itself (one request)
      const before = JSON.stringify((grn.attachments || []).map((a) => a.path));
      const attachmentsChanged = JSON.stringify(entry.attachments.map((a) => a.path)) !== before;
      return act(grnService.completeQC, id, {
        items: items.map((l, i) => {
          const line = entry.lines[i] || {};
          const rejected = Math.min(num(line.rejected), receivedOf(l));
          // In sheets: what the weight gives, less the refused ones (the count's difference goes with the accepted)
          const expected = num(l.expectedStockQty);
          const refused = rejected >= receivedOf(l) ? expected : Math.min(rejected, expected);
          return {
            itemIndex: i,
            ...(inSheets(l) ? { acceptedStockQty: Math.round((expected - refused) * 1e6) / 1e6, rejectedStockQty: refused } : {
            // Rounded: 300.3 - 100.1 would send 200.20000000000002, which the server refuses
            acceptedQty: Math.max(0, Math.round((num(l.receivedQty) - rejected) * 1e6) / 1e6),
            rejectedQty: rejected }),
            qcRemarks: line.remarks || "",
            ...(rejected > 0 ? { rejectionReasonCode: line.code || null, rejectionReason: line.reason || null } : {}),
          };
        }),
        qualityCheckNotes: entry.notes,
        ...(attachmentsChanged ? { attachments: entry.attachments } : {}),
        // The inspector is the current user (set by the server); the date falls back to today
        qualityCheckDate: entry.date ? new Date(entry.date).toISOString() : null,
      });
    }, afterQc("QC saved"));
  };
  const resetQC = () => run("reset", () => act(grnService.resetQC, id), ["QC reset", `${grn?.grnNumber} is back to pending QC; the lines can be inspected again`]);
  const post = () => run("post", () => act(grnService.post, id), (r) => ["GRN completed", r?.message || "Stock updated"]);

  const upload = async (files) => {
    for (const file of files) {
      try {
        const uploaded = await fileUpload(file, "grn");
        setEntry((prev) => ({ ...prev, attachments: [...prev.attachments, { name: file.name, path: uploaded[0] }] }));
      } catch (err) {
        showError("Upload failed", err?.message || file.name);
      }
    }
  };

  // ---------------------------------------------------------------- head
  const canPostNow = ["qc_passed", "qc_failed"].includes(status) && !grn?.postedToInventory && can.post;
  const canReset = ["qc_passed", "qc_failed"].includes(status) && !grn?.postedToInventory && can.qc;
  let primaryAction = null;
  const actionsMenu = [];
  if (grn) {
    if (editing) {
      primaryAction = blockedAsReceiver
        ? { label: "Complete QC", onClick: () => {}, isDisabled: true, tooltip: approvalRules.isPending ? "Loading…" : `You received these goods: only a role with '${ownQcRight}' may record their quality check` }
        : { label: "Complete QC", onClick: completeQC, isLoading: busyKey === "complete", shortcut: "mod+s" };
    }
    // QC failed: nothing goes to stock, so "post to stock" would be the wrong words
    if (canPostNow) primaryAction = { label: status === "qc_failed" ? "Complete GRN" : "Post to stock", onClick: post, isLoading: busyKey === "post", shortcut: "mod+s" };
    if (canReset) actionsMenu.push({ label: busyKey === "reset" ? "Resetting…" : "Reset QC", onClick: resetQC });
    if (retestLines.length && can.retest) primaryAction = { label: "Record retest result", onClick: recordRetest, isLoading: busyKey === "retest", shortcut: "mod+s" };
  }
  const secondaryAction = grn ? { label: "Open GRN", onClick: () => navigate(docUrlOf("grn", id)) } : null;

  // ---------------------------------------------------------------- fields
  const po = grn?.purchaseOrder && typeof grn.purchaseOrder === "object" ? grn.purchaseOrder : null;
  const poId = idOf(grn?.purchaseOrder);
  // The supplier as at receipt (the GRN's copy); older GRNs: the supplier master
  const supplierName = grn?.supplierSnapshot?.name || grn?.supplier?.supplierName || po?.supplier?.supplierName || "";
  const link = (to, label) => <Link as={RouterLink} to={to} textDecoration="underline">{label}</Link>;
  // Only what the inspector needs about the receipt (owner 2026-11-16, as the GRN page): the GRN, who it came from,
  // when, and whether it is inspected; the challan and lot only when noted. The PO is in the right panel's connections;
  // who received it is on the GRN. (Three author's columns: ERPNext's two-column form pours them evenly)
  const receiptColumns = grn ? [
    [
      { name: "grn", label: "GRN", display: link(docUrlOf("grn", id), grn.grnNumber) },
      { name: "supplier", label: "Supplier", value: supplierName },
    ],
    [
      { name: "receiptDate", label: "Received on", value: formatDate(grn.receiptDate) },
    ],
    [
      { name: "challanNumber", label: "Challan no.", hideEmpty: true, value: grn.challanNumber },
      { name: "lotNumber", label: "Lot number", hideEmpty: true, value: grn.lotNumber },
    ],
  ] : [];

  const inspectionColumns = grn ? [
    [{
      name: "inspector", label: "QC inspector",
      value: nameOf(grn.qualityCheckedBy),
      type: "custom",
      render: () => <Text fontSize="sm" py={2}>{user?.name || "You"} (you)</Text>,
    }],
    [{
      name: "date", label: "QC date",
      value: formatDate(grn.qualityCheckDate),
      type: "custom",
      render: () => <Input type="date" value={entry.date} max={getTodayForInput()} onChange={(e) => setEntry((p) => ({ ...p, date: e.target.value }))} />,
    }],
    [{ name: "notes", label: "QC notes", value: editing ? entry.notes : grn.qualityCheckNotes, type: "textarea", fullWidth: true }],
  ] : [];

  const inspected = status !== "pending_qc" && status !== "draft";
  const lineColumns = [
    { key: "item", label: "Item", render: (l) => (
      <Box>
        <Text fontSize="sm" color="fg.default">{l.itemName}</Text>
        {inSheets(l) && l.pallet && <Text fontSize="xs" color="fg.default">Pallet {l.pallet}</Text>}
        {inSheets(l) && l.specification && <Text fontSize="sm" fontWeight="semibold" data-testid="qc-ordered">Ordered: {l.specification}</Text>}
        <Text fontSize="xs" color="fg.subtle">{[labelOf("itemTypes", l.itemType), l.batchNumber ? `Batch ${l.batchNumber}` : ""].filter(Boolean).join(" · ")}</Text>
      </Box>
    ) },
    { key: "receivedQty", label: "Received", align: "right", render: (l) => formatQty(receivedOf(l), unitOf(l)) },
    {
      key: "rejected", label: "Rejected", align: "right",
      render: (l) => (rejectedOf(l) > 0 ? <Text fontSize="sm" color="indicator.red.fg">{formatQty(rejectedOf(l), unitOf(l))}</Text> : "—"),
      edit: (l, i) => (
        <Input
          type="number" size="sm" w="96px" ml="auto" textAlign="right" min={0} max={receivedOf(l)}
          aria-label={`Rejected ${l.itemName}`}
          value={entry.lines[i]?.rejected ? entry.lines[i].rejected : ""}
          placeholder="0"
          onChange={(e) => setRejected(i, e.target.value)}
        />
      ),
    },
    {
      key: "accepted", label: "Accepted", align: "right",
      render: (l) => formatQty(inspected ? acceptedOf(l) : 0, unitOf(l)) || "—",
      edit: (l, i) => <Text fontSize="sm" color="indicator.green.fg">{formatQty(receivedOf(l) - num(entry.lines[i]?.rejected), unitOf(l))}</Text>,
    },
    {
      key: "reason", label: "Rejection reason",
      render: (l) => (num(l.rejectedQty) > 0 ? [labelOf("rejectionReasons", l.rejectionReasonCode), l.rejectionReason].filter(Boolean).join(": ") : "—"),
      edit: (l, i) => (
        <VStack spacing={1} align="stretch" minW="170px">
          <Select
            size="sm" placeholder="Choose reason" aria-label={`Rejection reason ${l.itemName}`}
            value={entry.lines[i]?.code || ""}
            isDisabled={!(entry.lines[i]?.rejected > 0)}
            onChange={(e) => setLine(i, { code: e.target.value })}
          >
            {/* Only the reasons in use now; an inactive one is sent for the words of older GRNs */}
            {enumOptions("rejectionReasons").filter((o) => o.active !== false || o.value === entry.lines[i]?.code).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
          {needsNote(entry.lines[i]?.code) && (
            <Input size="sm" placeholder="Describe the reason" value={entry.lines[i]?.reason || ""} onChange={(e) => setLine(i, { reason: e.target.value })} />
          )}
        </VStack>
      ),
    },
    {
      key: "result", label: "Result",
      render: (l) => {
        const r = inspected ? (l.qcStatus === "partial" ? "partial" : l.qcStatus || "pending") : "pending";
        return <Text fontSize="sm" color={RESULT_COLOR[r] || "fg.muted"}>{labelOf("qcStatuses", r)}</Text>;
      },
      edit: (l, i) => {
        const r = resultOf(receivedOf(l), num(entry.lines[i]?.rejected));
        return <Text fontSize="sm" color={RESULT_COLOR[r]}>{labelOf("qcStatuses", r)}</Text>;
      },
    },
    {
      // Quick fill: accept everything (0 rejected) / reject everything
      key: "quick", label: "", hidden: !editing, render: () => null,
      edit: (l, i) => (inSheets(l) ? (
        <HStack spacing={1} justify="flex-end">
          <Button size="xs" variant="outline" colorScheme="green" aria-label={`Accept all ${l.itemName}`} onClick={() => setRejected(i, 0)}>Matches</Button>
          <Button size="xs" variant="outline" colorScheme="red" aria-label={`Reject all ${l.itemName}`} onClick={() => setEntry((prev) => ({ ...prev, lines: prev.lines.map((x, k) => (k === i ? { ...x, rejected: receivedOf(l), code: x.rejected < receivedOf(l) ? "" : x.code } : x)) }))}>Does not match</Button>
        </HStack>
      ) : (
        <HStack spacing={1} justify="flex-end">
          <Tooltip label="Accept all"><IconButton size="xs" variant="outline" colorScheme="green" icon={<FiCheck />} aria-label={`Accept all ${l.itemName}`} onClick={() => setRejected(i, 0)} /></Tooltip>
          <Tooltip label="Reject all"><IconButton size="xs" variant="outline" colorScheme="red" icon={<FiX />} aria-label={`Reject all ${l.itemName}`} onClick={() => setRejected(i, l.receivedQty)} /></Tooltip>
        </HStack>
      )),
    },
  ];

  const attachments = editing ? entry.attachments : (grn?.attachments || []);
  const attachmentsBlock = (
    <HStack spacing={3} flexWrap="wrap" align="flex-start">
      {attachments.map((file, i) => (
        <Box key={`${file.path}-${i}`} position="relative" w="88px">
          <Link href={`${photoUrl}/${file.path}`} isExternal title={file.name}>
            <Image src={`${photoUrl}/${file.path}`} fallbackSrc={noImage} alt={file.name || `Attachment ${i + 1}`} w="88px" h="64px" objectFit="cover" borderRadius="md" border="1px solid" borderColor="border.default" />
          </Link>
          <Text fontSize="xs" color="fg.subtle" noOfLines={1} title={file.name}>{file.name || `Attachment ${i + 1}`}</Text>
          {editing && (
            <IconButton
              icon={<FiTrash2 />} size="xs" colorScheme="red" position="absolute" top={-2} right={-2} aria-label={`Remove ${file.name}`}
              onClick={() => setEntry((p) => ({ ...p, attachments: p.attachments.filter((_, k) => k !== i) }))}
            />
          )}
        </Box>
      ))}
      {editing && (
        <Box>
          <Button size="sm" variant="secondary" leftIcon={<FiPaperclip />} onClick={() => document.getElementById("qc-attachment-input")?.click()}>
            Add photo / report
          </Button>
          <Text fontSize="xs" color="fg.subtle" mt={1}>Images or PDF</Text>
          <input
            id="qc-attachment-input" type="file" accept="image/*,.pdf" multiple hidden
            onChange={(e) => { upload(Array.from(e.target.files || [])); e.target.value = null; }}
          />
        </Box>
      )}
      {!editing && attachments.length === 0 && <Text fontSize="sm" color="fg.muted">No attachments</Text>}
    </HStack>
  );

  const details = grn && (
    <>
      <FieldSection label="Receipt">
        <FieldGrid mode="read" columns={receiptColumns} />
      </FieldSection>
      <FieldSection label={`Lines (${items.length})`} id="qc-lines">
        <ItemsGrid mode={editing ? "edit" : "read"} columns={lineColumns} rows={items} emptyText="No lines" errorLine={lineError} renderBelow={editing ? undefined : (l, i) => afterQcRowOf(grn, i)} />
      </FieldSection>
      {status === "posted" && <PalletRacks grn={id} from={`${grn.grnNumber}, ${supplierName}`} />}
      <FieldSection label="Retest (sent back by the manager)" hidden={!retestLines.length} id="qc-retest">
        <ItemsGrid
          mode="read"
          rows={retestLines}
          rowKey={(l) => String(l._id)}
          columns={[
            { key: "item", label: "Item", render: (l) => l.itemName },
            { key: "qty", label: "To retest", align: "right", render: (l) => formatQty(l.retestQty, l.unit) },
            { key: "passed", label: "Passed (keep)", align: "right", render: (l) => (
              <Input size="sm" type="number" min={0} w="100px" textAlign="right" aria-label={`Passed ${l.itemName}`} isDisabled={!can.retest}
                value={retest[String(l._id)]?.passed ?? ""} placeholder={formatNumber(l.retestQty)} onChange={(e) => setRetestValue(String(l._id), "passed", e.target.value)} />
            ) },
            { key: "failed", label: "Failed (return)", align: "right", render: (l) => (
              <Input size="sm" type="number" min={0} w="100px" textAlign="right" aria-label={`Failed ${l.itemName}`} isDisabled={!can.retest}
                value={retest[String(l._id)]?.failed ?? ""} placeholder="0" onChange={(e) => setRetestValue(String(l._id), "failed", e.target.value)} />
            ) },
          ]}
        />
        <Input mt={2} size="sm" aria-label="Retest note" placeholder="Retest note (optional), e.g. re-measured: within tolerance" value={retestNote} onChange={(e) => setRetestNote(e.target.value)} isDisabled={!can.retest} />
      </FieldSection>
      {!editing && <AfterQcSection grn={grn} id="qc-after" />}
      <FieldSection label="Inspection" hidden={!editing && !grn.qualityCheckDate && !grn.qualityCheckNotes}>
        <FieldGrid
          mode={editing ? "edit" : "read"}
          columns={inspectionColumns}
          onChange={(name, value) => setEntry((p) => ({ ...p, [name]: value }))}
        />
      </FieldSection>
      <FieldSection label="Attachments" hidden={!editing && attachments.length === 0}>
        {attachmentsBlock}
      </FieldSection>
    </>
  );

  // ---------------------------------------------------------------- connections (side panel)
  const pr = grn?.purchaseReturn && typeof grn.purchaseReturn === "object" ? grn.purchaseReturn : null;
  const prId = idOf(grn?.purchaseReturn);
  const connections = grn && (
    <ConnectionsPanel variant="side" groups={[
      { label: "Receipt", items: [
        { label: "Goods Receipt Note", count: 1, docs: [{ label: grn.grnNumber, to: docUrlOf("grn", id) }] },
        { label: "Purchase Order", count: poId ? 1 : 0, docs: poId ? [{ label: po?.poNumber || "Open", to: viewUrlOf("po", poId) }] : [] },
      ] },
      { label: "Rejected goods", items: [
        { label: "Purchase Return", count: prId ? 1 : 0, docs: prId ? [{ label: pr?.returnNumber || "Open", to: viewUrlOf("purchaseReturn", prId), status: indicatorForStatus("purchaseReturn", pr?.returnStatus)?.label }] : [] },
      ] },
    ]} />
  );

  const tabs = grn ? [
    { key: "details", label: "Details", content: details },
  ] : [];

  const meta = grn ? [
    // When it was recorded (the receipt date is a calendar day, not a time: shown as a date when it is another day)
    { key: "received", text: `Received by ${nameOf(grn.receivedBy) || nameOf(grn.createdBy) || "the store"}`, at: grn.createdAt || grn.receiptDate, comment: grn.receiptDate && grn.createdAt && formatDate(grn.receiptDate) !== formatDate(grn.createdAt) ? `Receipt date ${formatDate(grn.receiptDate)}` : undefined },
    grn.qualityCheckDate && { key: "qc", text: `QC done by ${nameOf(grn.qualityCheckedBy) || "the inspector"}`, at: grn.qualityCheckDate },
    grn.postedAt && { key: "posted", text: `Posted to stock by ${nameOf(grn.postedBy) || "someone"}`, at: grn.postedAt },
  ].filter(Boolean) : [];

  // ---------------------------------------------------------------- render
  if (!grn) {
    const notFound = docQuery.query?.isError;
    return (
      <Center minH="240px" flexDirection="column" gap={3}>
        {notFound ? (
          <>
            <Text fontSize="sm" color="fg.muted">{getErrorMessage(docQuery.query.error, "Goods Receipt Note not found.")}</Text>
            <Button size="sm" variant="secondary" onClick={() => navigate(BASE)}>Back to Quality Check</Button>
          </>
        ) : <Spinner size="md" color="fg.subtle" />}
      </Center>
    );
  }

  return (
    <DocPage
      // ERPNext's desk look, as the GRN page (owner 2026-11-16), with its right panel kept: the history and the connected
      // documents (GRN, PO, purchase return); no help sentences under the tables
      look="erp"
      breadcrumbs={[{ label: "Inventory" }, { label: "Quality Check", to: BASE }]}
      title={`QC · ${grn.grnNumber}`}
      subtitle={supplierName || undefined}
      indicator={<StatusIndicator docType="grn" doc={grn} size="md" />}
      primaryAction={primaryAction}
      secondaryAction={secondaryAction}
      actionsMenu={actionsMenu}
      busy={!!busyKey}
      notice={editing && blockedAsReceiver
        ? { color: "orange", text: `You received ${grn.grnNumber}: only a role with '${ownQcRight}' may record its quality check (the receiver is not the inspector). Ask a QC inspector, or log in as one.` }
        : qcNotice(grn, { canUpdate: can.qc, canPost: can.post })}
      tabs={tabs}
      meta={meta}
      sideBelow={connections}
      activity={(
        <>
          <DocTimeline docId={id} testId="qc-comments" commentsOnly />
          <ActivityFeed docType="grn" docId={id} queryKey={[...qk.inventory.grn.detail(id), "activity"]} />
        </>
      )}
    />
  );
}
