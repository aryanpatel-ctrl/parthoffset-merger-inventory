import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { useNavigate } from "react-router-dom";
import { Box, FormControl, Link, Select, SimpleGrid, Tag } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import CustomButton from "../../../shared/components/forms/CustomButton";
import { ReasonDialog } from "../../../shared/doc";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { formatDate } from "../../../shared/doc/format.js";
import { StatusTabs } from "../../../shared/list/StatusParts";
import { usePermission } from "../../../hooks/usePermission";
import { REJECTED_TABS } from "../woWords";
import CustomerOk, { customerOkWhy } from "../components/CustomerOk";

const n = (v) => Number(v || 0).toLocaleString("en-IN");
const btn = { height: "1.5rem", fontSize: "0.75rem" };
const FIELDS = [["good", "Good again"], ["useAsIs", "Use as is"], ["rework", "Rework"], ["scrap", "Scrap"]];

/**
 * Rejected Goods (owner 2026-12-26): finished pieces in quarantine, a customer's return or Final QC's rejects, each line
 * one order's pieces of one work order. QC decides them: good again (free for dispatch), rework (its result told when it
 * comes back) or scrap with a reason. A decision is cancelled with why while its pieces are still there. The Job Sheet
 * Preparation list's look
 */
export default function RejectedGoods() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { act } = useDocAction();
  const mayDecide = hasPermission("workOrder_qc");
  const [tab, setTab] = useState("decide");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [head, setHead] = useState({ counts: {}, reasons: [], useAsIsOk: true });
  const [reload, setReload] = useState(0);
  const [ask, setAsk] = useState(null);
  const [form, setForm] = useState({});
  const loadHead = useCallback(() => {
    apiClient.get("/fg-quarantine?limit=1").then((res) => setHead({ counts: res?.data?.counts || {}, reasons: res?.data?.reasons || [], useAsIsOk: res?.data?.useAsIsOk !== false })).catch(() => setHead({ counts: {}, reasons: [] }));
  }, []);
  useEffect(() => { loadHead(); }, [loadHead, reload]);
  const tabs = Object.fromEntries(Object.entries(REJECTED_TABS).map(([k, t]) => [k, { ...t, label: head.counts[k] === undefined ? t.label : `${t.label} (${head.counts[k]})` }]));

  const open = (kind, r) => { setForm({ good: "", useAsIs: "", rework: "", scrap: "", reason: "" }); setAsk({ kind, r }); };
  const send = async (path, body, done) => {
    await act(() => apiClient.post(`/fg-quarantine${path}`, body), done, "Not done", { rethrow: true });
    setAsk(null);
    setReload((x) => x + 1);
  };
  const idOf = (r) => r?._id ?? r?.id;
  const fields = ask?.kind === "reworked" ? [["good", "Good"], ["scrap", "Scrap"]] : FIELDS;
  const total = fields.reduce((t, [k]) => t + Number(form[k] || 0), 0);
  const most = ask?.kind === "reworked" ? ask.r.rework : ask?.r?.left;
  const reason = head.reasons.find((x) => x.code === form.reason);

  const common = [
    { name: "Order", value: "orderNumber", render: (r) => r.orderNumber || "-" },
    { name: "Product", value: "productName", render: (r) => r.productName || "-" },
    { name: "Work Order", value: "batch", render: (r) => (r.woId ? <Link color="blue.500" onClick={() => navigate(`/admin/work-order/view/${r.woId}`)}>{r.batch}</Link> : r.batch || "-") },
  ];
  const columns = tab === "decide" ? [
    ...common,
    { name: "To decide", value: "left", render: (r) => n(r.left) },
    { name: "At rework", value: "rework", render: (r) => (r.rework ? n(r.rework) : "-") },
    { name: "Customer", value: "clientName", render: (r) => r.clientName || "-" },
    { name: "From", value: "from", render: (r) => r.from },
    { name: "Why", value: "why", render: (r) => r.why || "-" },
  ] : [
    { name: "Decision", value: "number", render: (r) => r.number },
    { name: "Date", value: "createdAt", render: (r) => formatDate(r.createdAt) },
    ...common,
    { name: "Good again", value: "good", render: (r) => n(r.good + (r.reworkGood || 0)) },
    { name: "Used as is", value: "useAsIs", render: (r) => (r.useAsIs ? `${n(r.useAsIs)} (${r.concession}${r.customerBy ? `; ${r.customerBy} agreed ${formatDate(r.customerOn)}` : ""})` : "-") },
    { name: "Rework", value: "rework", render: (r) => (r.rework ? n(r.rework) : "-") },
    { name: "Scrap", value: "scrap", render: (r) => n(r.scrap + (r.reworkScrap || 0)) },
    { name: "Why scrapped", value: "reason", render: (r) => [...new Set([r.reason, r.reworkReason].filter(Boolean))].join(", ") || "-" },
    { name: "Note", value: "note", render: (r) => [r.note, r.reworkNote].filter(Boolean).join("; ") || "-" },
    { name: "Status", value: "status", render: (r) => <Tag size="sm" variant="solid" color="white" bg={r.status === "cancelled" ? "#6c757d" : REJECTED_TABS[r.status]?.color}>{r.status === "cancelled" ? "Cancelled" : r.status === "rework" ? "At rework" : "Decided"}</Tag> },
  ];

  return (
    <Box data-testid="rejected-goods">
      <Helmet><title>Rejected Goods | Parthoffset</title></Helmet>
      <ListingLayout
        key={tab}
        url="/fg-quarantine"
        searchFields={["orderNumber"]}
        preFilters={{ tab: { $in: [tab] } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        reload={reload}
        status="all"
        jobSheetStyle
        columns={columns}
        extraButtons={<StatusTabs tabs={tabs} tab={tab} onTab={setTab} testId="rejected-tabs" />}
        createPermission={false}
        updatePermission={false}
        deletePermission={false}
        viewPermission={false}
        extraActionsInMenu
        renderExtraActions={mayDecide ? (r) => (
          <>
            {tab === "decide" && <CustomButton style={btn} onClick={() => open("decide", r)} data-testid={`rg-decide-${r.orderNumber}`}>Decide</CustomButton>}
            {tab === "rework" && <CustomButton style={btn} onClick={() => open("reworked", r)} data-testid={`rg-reworked-${r.number}`}>Rework done</CustomButton>}
            {tab !== "decide" && r.status !== "cancelled" && <CustomButton designType={3} style={btn} onClick={() => open("cancel", r)} data-testid={`rg-cancel-${r.number}`}>Cancel</CustomButton>}
          </>
        ) : undefined}
        moduleName="rejectedGoods"
      />

      <ReasonDialog
        isOpen={ask?.kind === "decide" || ask?.kind === "reworked"}
        title={ask?.kind === "reworked" ? `Rework done: ${ask.r.number}, ${n(ask.r.rework)} pieces` : `${ask?.r?.orderNumber || ""}: ${n(ask?.r?.left)} pieces to decide`}
        placeholder="Note"
        confirmLabel="Save"
        colorScheme="blue"
        minLength={0}
        validate={() => {
          if (fields.some(([k]) => !Number.isInteger(Number(form[k] || 0)) || Number(form[k] || 0) < 0)) return "Whole numbers only";
          if (!total) return "Give the pieces";
          if (ask.kind === "reworked" ? total !== most : total > most) return ask.kind === "reworked" ? `Good and scrap add up to ${n(most)}` : `At most ${n(most)}`;
          if (Number(form.scrap) > 0 && !form.reason) return "Why scrapped? Choose a reason";
          return customerOkWhy(form.useAsIs, form, head.useAsIsOk);
        }}
        onClose={() => setAsk(null)}
        onConfirm={(note) => {
          if (Number(form.scrap) > 0 && reason?.needsNote && !note) throw new Error(`"${reason.label}" needs a note`);
          const body = { ...Object.fromEntries(fields.map(([k]) => [k, Number(form[k] || 0)])), ...(Number(form.useAsIs) > 0 ? { concession: form.concession, customerBy: form.customerBy, customerOn: form.customerOn } : {}), reason: Number(form.scrap) > 0 ? form.reason : undefined, note: note || undefined };
          return ask.kind === "reworked" ? send(`/${idOf(ask.r)}/reworked`, body, "Rework done")
            : send("", { ...body, orderId: ask.r.orderId, itemId: ask.r.itemId, storageLocationId: ask.r.storageLocationId, batch: ask.r.batch }, "Decided");
        }}
      >
        <SimpleGrid columns={fields.length} spacing={3} mb={2}>
          {fields.map(([k, label]) => (
            <FormControl key={k}><CustomFormLabel>{label}</CustomFormLabel>
              <CustomInput type="number" min={0} step={1} value={form[k] ?? ""} onChange={(e) => setForm((x) => ({ ...x, [k]: e.target.value }))} aria-label={label} data-testid={`rg-${k}`} /></FormControl>
          ))}
        </SimpleGrid>
        {ask?.kind === "decide" && Number(form.useAsIs) > 0 && <CustomerOk v={form} set={(k, val) => setForm((x) => ({ ...x, [k]: val }))} testId="rg" />}
        {Number(form.scrap) > 0 && (
          <FormControl mb={2}><CustomFormLabel>Why scrapped</CustomFormLabel>
            <Select size="sm" fontSize="0.8rem" value={form.reason} onChange={(e) => setForm((x) => ({ ...x, reason: e.target.value }))} aria-label="Why scrapped" data-testid="rg-reason">
              <option value="">Choose</option>
              {head.reasons.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
            </Select></FormControl>
        )}
      </ReasonDialog>

      <ReasonDialog
        isOpen={ask?.kind === "cancel"}
        title={`Cancel ${ask?.r?.number || ""}?`}
        placeholder="Why it is cancelled (e.g. wrong count)"
        confirmLabel="Cancel decision"
        onClose={() => setAsk(null)}
        onConfirm={(why) => send(`/${idOf(ask.r)}/cancel`, { reason: why }, `${ask.r.number} cancelled`)}
      />
    </Box>
  );
}
