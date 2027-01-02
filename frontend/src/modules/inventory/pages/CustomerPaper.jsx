import { useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { Box, Flex, HStack, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalHeader, ModalOverlay, Select, SimpleGrid, Tag, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { getErrorMessage } from "../../../api/query";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import CustomButton from "../../../shared/components/forms/CustomButton";
import CustomSelect from "../../../shared/components/forms/CustomSelect";
import { ReasonDialog } from "../../../shared/doc";
import { formatDate } from "../../../shared/doc/format.js";
import { StatusTabs } from "../../../shared/list/StatusParts";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { usePermission } from "../../../hooks/usePermission";
import { useRemoteSearch } from "../../../hooks/useRemoteSearch";
import { Act, Field, Grid, NumberBox, box, said, useAct, useDesk } from "../pallets/parts";
import { printPallets } from "../pallets/labels";
import { n } from "../pallets/sheets";
import { paperLabel } from "../components/mr/mrForm";

const TABS = {
  all: { label: "All", color: "#275B9B" },
  waiting_qc: { label: "Waiting for QC", color: "#FFA800", count: "waiting" },
  to_give_back: { label: "To give back", color: "#F64E60", count: "give" },
};
const STATUS = { waiting_qc: { label: "Waiting for QC", color: "#FFA800" }, done: { label: "In stock", color: "#0BB783" }, cancelled: { label: "Cancelled", color: "#6c757d" } };
const num = (v) => Number(v) || 0;
const sum = (r, k) => (r.lines || []).reduce((t, l) => t + num(l[k]), 0);

/** A customer's own paper comes in, with no PO: whose, which paper, its pallets counted */
function Receive({ onClose, onDone }) {
  const choices = useDesk("/customer-paper/choices");
  const papers = useRemoteSearch("/paper/dropdown", { status: 1 });
  const act = useAct();
  const [f, setF] = useState({ clientId: "", paperId: "", scrapOwner: "customer", challanNo: "", vehicleNo: "", storageLocationId: "" });
  const [rows, setRows] = useState([""]);
  const { browse } = papers;
  useEffect(() => { browse?.(20); }, [browse]);
  const set = (x) => setF((s) => ({ ...s, ...x }));
  const stores = choices.data?.stores ?? [];
  const total = rows.reduce((t, r) => t + num(r), 0);
  const stop = !f.clientId ? "Choose the customer" : !f.paperId ? "Choose the paper" : !f.challanNo.trim() ? "Write the challan number" : stores.length > 1 && !f.storageLocationId ? "Choose the store" : total > 0 ? "" : "Enter the count first";
  return (
    <Modal isOpen onClose={onClose} size="3xl" scrollBehavior="inside"><ModalOverlay /><ModalContent data-testid="customer-paper-form"><ModalHeader fontSize="1rem">Receive a customer&apos;s own paper</ModalHeader><ModalCloseButton />
      <ModalBody pb={5}>
        <SimpleGrid columns={{ base: 1, md: 3 }} spacing={3} mb={3}>
          <Field label="Customer" w="100%"><Select {...box} value={f.clientId} onChange={(e) => set({ clientId: e.target.value })} aria-label="Customer" data-testid="cp-customer"><option value="">Choose</option>{(choices.data?.customers ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
          <Box gridColumn={{ md: "span 2" }}><Field label="Paper" w="100%"><CustomSelect placeholder="Choose" isSearchable onSearch={papers.search} value={f.paperId} onChange={(e) => set({ paperId: e.target.value })} aria-label="Paper">{papers.found.map((p) => <option key={p._id} value={p._id}>{paperLabel(p)}</option>)}</CustomSelect></Field></Box>
          <Field label="Challan no." w="100%"><Input {...box} value={f.challanNo} onChange={(e) => set({ challanNo: e.target.value })} aria-label="Challan no." data-testid="cp-challan" /></Field>
          <Field label="Vehicle no." w="100%"><Input {...box} value={f.vehicleNo} onChange={(e) => set({ vehicleNo: e.target.value.toUpperCase() })} aria-label="Vehicle no." /></Field>
          <Field label="Scrap belongs to" w="100%"><Select {...box} value={f.scrapOwner} onChange={(e) => set({ scrapOwner: e.target.value })} aria-label="Scrap belongs to"><option value="customer">The customer</option><option value="us">Us</option></Select></Field>
          {stores.length > 1 && <Field label="Store" w="100%"><Select {...box} value={f.storageLocationId} onChange={(e) => set({ storageLocationId: e.target.value })} aria-label="Store" data-testid="cp-store"><option value="">Choose</option>{stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>}
        </SimpleGrid>
        <Grid head={["Pallet", "#Sheets counted", ""]} rows={rows.map((r, i) => ({ key: i, cells: [
          `Pallet ${i + 1}`, <NumberBox key="c" value={r} onChange={(v) => setRows((x) => x.map((y, k) => (k === i ? v : y)))} label={`Sheets counted, pallet ${i + 1}`} testId={`cp-counted-${i}`} />,
          rows.length > 1 ? <Act key="x" plain onClick={() => setRows((x) => x.filter((_, k) => k !== i))}>Remove</Act> : null,
        ] }))} />
        <Flex justify="space-between" align="center" mt={3}>
          <Act plain onClick={() => setRows((x) => [...x, ""])} testId="cp-add-pallet">Add pallet</Act>
          <HStack spacing={4}><Text fontSize="0.8rem">{`${n(total)} sheets`}</Text>
            <Act why={stop} testId="cp-save" onClick={() => act("/customer-paper", { ...f, storageLocationId: f.storageLocationId || undefined, rows: rows.map((counted) => ({ counted })) }, () => { onClose(); onDone(); })}>Save and send to QC</Act></HStack>
        </Flex>
      </ModalBody></ModalContent></Modal>
  );
}

/** Its check: each pallet matches or not, and the damaged sheets of one that does */
function Check({ row, onClose, onDone }) {
  const act = useAct();
  const [say, setSay] = useState({});
  const set = (id, x) => setSay((s) => ({ ...s, [id]: { ...s[id], ...x } }));
  const stop = row.lines.map((l) => {
    const s = say[l.lineId];
    if (s?.matches === undefined) return `Say if ${l.pallet} matches`;
    return s.matches && num(s.damaged) >= num(l.quantity) ? "Damaged must be less than the pallet" : "";
  }).find(Boolean) ?? "";
  return (
    <Modal isOpen onClose={onClose} size="3xl" scrollBehavior="inside"><ModalOverlay /><ModalContent data-testid="customer-paper-check"><ModalHeader fontSize="1rem">{`Check ${row.number}, ${row.customer}`}</ModalHeader><ModalCloseButton />
      <ModalBody pb={5}>
        <Text fontSize="0.9rem" fontWeight="600" mb={2}>{[row.item?.quality || row.item?.name, row.item?.gsm ? `${row.item.gsm} GSM` : "", row.item?.size].filter(Boolean).join(", ")}</Text>
        <Grid head={["Pallet", "#Sheets", "Result", "#Damaged sheets"]} rows={row.lines.map((l) => {
          const s = say[l.lineId] ?? {};
          return { key: l.lineId, cells: [
            <b key="b">{l.pallet}</b>, n(l.quantity),
            <HStack key="r" spacing={1}><Act plain={s.matches !== true} testId={`cp-yes-${l.pallet}`} onClick={() => set(l.lineId, { matches: true })}>Matches</Act><Act plain={s.matches !== false} testId={`cp-no-${l.pallet}`} onClick={() => set(l.lineId, { matches: false, damaged: "" })}>Does not match</Act></HStack>,
            s.matches ? <NumberBox key="d" value={s.damaged ?? ""} onChange={(v) => set(l.lineId, { damaged: v })} label={`Damaged of ${l.pallet}`} testId={`cp-damaged-${l.pallet}`} /> : null,
          ] };
        })} />
        <Flex justify="flex-end" mt={3}><Act why={stop} testId="cp-check-save" onClick={() => act(`/customer-paper/${row.id}/qc`, { lines: row.lines.map((l) => ({ lineId: l.lineId, matches: say[l.lineId].matches, damaged: num(say[l.lineId].damaged) })) }, () => { onClose(); onDone(); })}>Save check</Act></Flex>
      </ModalBody></ModalContent></Modal>
  );
}

/**
 * Customer's Paper (owner 2027-01-01): the paper customers send for their own jobs, received with no PO, counted and
 * checked as any delivery, in stock at no value; its bad sheets and what is left over go back to them. Opened from the
 * GRN list; the same list look
 */
export default function CustomerPaper() {
  const { hasPermission } = usePermission();
  const { showError } = useCustomToast();
  const may = { receive: hasPermission("grn_create"), qc: hasPermission("grn_qc"), back: hasPermission("stockTransfer_create") };
  const [tab, setTab] = useState("all");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [counts, setCounts] = useState({});
  const [reload, setReload] = useState(0);
  const [open, setOpen] = useState(null); // { kind: "receive" | "check" | "cancel", row }
  const done = () => setReload((x) => x + 1);
  const act = useAct(done);
  useEffect(() => {
    apiClient.get("/inventory-desk/customer-paper?limit=1").then((res) => setCounts(res?.data?.counts || {})).catch(() => setCounts({}));
  }, [reload]);
  const tabs = Object.fromEntries(Object.entries(TABS).map(([k, t]) => [k, { ...t, label: counts[t.count] ? `${t.label} (${counts[t.count]})` : t.label }]));
  const style = { height: "1.5rem", fontSize: "0.7rem", minWidth: "auto", padding: "0 0.5rem" };
  const labels = (r) => printPallets(r.number, r.lines.map((l) => ({ batch: l.pallet, item: r.item, quantity: num(l.quantity), from: r.number }))).catch((e) => showError("Not printed", getErrorMessage(e)));
  const waits = (r) => r.status === "waiting_qc";
  const toGive = (r) => r.status === "done" && r.lines?.some((l) => l.badHere);
  return (
    <Box data-testid="customer-paper">
      <Helmet><title>Customer&apos;s Paper | Parthoffset</title></Helmet>
      <ListingLayout
        url="/inventory-desk/customer-paper"
        searchFields={["number", "customer", "item", "challanNo"]}
        preFilters={tab === "all" ? undefined : { paperTab: { $in: [tab] } }}
        query={query} setQuery={setQuery} filters={filters} setFilters={setFilters}
        status="all"
        jobSheetStyle
        reload={reload}
        columns={[
          { name: "Number", value: "number", render: (r) => <b>{r.number}</b> },
          { name: "Customer", value: "customer", render: (r) => r.customer },
          { name: "Paper", value: "item", render: (r) => r.item?.name },
          { name: "Challan", value: "challanNo", render: (r) => r.challanNo || "-" },
          { name: "Date", value: "date", render: (r) => formatDate(r.date) },
          { name: "Pallets", value: "pallets", render: (r) => r.lines?.length ?? 0 },
          { name: "Sheets", value: "sheets", render: (r) => said(r.item, sum(r, "quantity")) },
          { name: "Bad sheets", value: "bad", render: (r) => (sum(r, "damaged") > 0 ? `${n(sum(r, "damaged"))}${toGive(r) ? "" : ", given back"}` : "-") },
          { name: "Receipt Status", value: "status", render: (r) => {
            const s = r.direction === "return" ? { label: "Returned", color: "#8950FC" } : STATUS[r.status] || { label: r.status, color: "#6c757d" };
            return <Tag size="sm" variant="solid" bg={s.color} color="white" whiteSpace="nowrap">{s.label}</Tag>;
          } },
        ]}
        extraButtons={<StatusTabs tabs={tabs} tab={tab} onTab={setTab} testId="customer-paper-tabs" />}
        extraButtonsRight={may.receive ? <CustomButton style={{ height: "1.75rem", fontSize: "0.75rem" }} onClick={() => setOpen({ kind: "receive" })} data-testid="cp-receive">Receive paper</CustomButton> : null}
        createPermission={false} updatePermission={false} deletePermission={false} viewPermission={false}
        hideRowActionsCondition={(r) => r.status === "cancelled" || r.direction === "return"}
        actionsWidth="230px"
        renderExtraActions={(r) => (
          <HStack spacing={1}>
            {waits(r) && may.qc && <CustomButton style={style} onClick={() => setOpen({ kind: "check", row: r })} data-testid={`cp-check-${r.number}`}>Check</CustomButton>}
            {toGive(r) && may.back && <CustomButton style={style} onClick={() => act(`/customer-paper/${r.id}/bad-back`)} data-testid={`cp-back-${r.number}`}>Bad sheets given back</CustomButton>}
            <CustomButton style={style} designType={3} onClick={() => labels(r)}>Labels</CustomButton>
            {waits(r) && may.receive && <CustomButton style={style} designType={2} onClick={() => setOpen({ kind: "cancel", row: r })}>Cancel</CustomButton>}
          </HStack>
        )}
        moduleName="customer-paper"
      />
      {open?.kind === "receive" && <Receive onClose={() => setOpen(null)} onDone={done} />}
      {open?.kind === "check" && <Check row={open.row} onClose={() => setOpen(null)} onDone={done} />}
      <ReasonDialog isOpen={open?.kind === "cancel"} title={`Cancel ${open?.row?.number ?? ""}?`} placeholder="Why it is cancelled" confirmLabel="Cancel receipt" closeLabel="Keep" minLength={3} onClose={() => setOpen(null)}
        onConfirm={async (reason) => { await apiClient.post(`/inventory-desk/customer-paper/${open.row.id}/cancel`, { reason }); setOpen(null); done(); }} />
    </Box>
  );
}
