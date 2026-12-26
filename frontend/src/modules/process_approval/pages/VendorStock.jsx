/**
 * Process Approval › Stock at vendors (owner 2026-12-26): our stock kept at tooling vendors, per vendor and kind (blank
 * printing and coating plates, die boards, foil and emboss block blanks). A step sent to the vendor uses its pieces; a
 * piece rejected at QC is remade from the vendor's own when it is its mistake, from ours when it is ours. Each row: what
 * is there, what was added and used, its moves (History), stock added, and the count put right with why.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Helmet } from "react-helmet";
import { Link as RouterLink, useNavigate } from "react-router-dom";
import { Box, FormControl, Link, Modal, ModalBody, ModalCloseButton, ModalContent, ModalHeader, ModalOverlay, Select, SimpleGrid, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import ListReport from "../../../shared/list/ListReport";
import { ReasonDialog } from "../../../shared/doc";
import CustomButton from "../../../shared/components/forms/CustomButton";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import { usePermission } from "../../../hooks/usePermission";
import { VENDOR_STOCK_KINDS } from "../../../shared/vendorStock";
import { useStyledToast as useToast } from "../../../hooks/useCustomToast";

// The document that put stock there: a stock transfer from our store, the goods receipt of a PO delivered there
const DOC_PAGE = { TRF: (id) => `/admin/inventory/stock-transfer/edit/${id}`, GRN: (id) => `/admin/inventory/grn/${id}` };
const docOf = (res) => res?.data?.data ?? res?.data ?? null;
const idOf = (x) => (x && typeof x === "object" ? x._id ?? x.id ?? "" : x ?? "");
const n = (v) => Number(v || 0).toLocaleString("en-IN");
const when = (v) => (v ? new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
const th = { px: "6px", py: "4px", fontSize: "0.72rem", textTransform: "none", letterSpacing: 0 };
const td = { px: "6px", py: "4px", fontSize: "0.75rem" };

export default function VendorStock() {
  const toast = useToast();
  const { hasPermission } = usePermission();
  const mayChange = hasPermission("vendor_update") || hasPermission("supplier_update");
  const navigate = useNavigate();
  // Out of our store: a draft Stock Transfer to the vendor (its challan), then its Send to vendor
  const maySend = hasPermission("stockTransfer_create");
  const sendTo = (r) => navigate(`/admin/inventory/stock-transfer/create?purpose=send_to_vendor${r ? `&vendor=${idOf(r.supplierId)}&kind=${r.kind}` : ""}`);
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);
  const [typed, setTyped] = useState("");
  const [kind, setKind] = useState("");
  const [sort, setSort] = useState("");
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(25);
  const [ask, setAsk] = useState(null);
  const [history, setHistory] = useState(null);
  const [form, setForm] = useState({ supplierId: "", kind: "printing_plate", quantity: "", count: "" });

  const load = useCallback(() => apiClient.get("/vendor-stock").then((res) => { setData(docOf(res)); setError(false); }).catch(() => setError(true)), []);
  useEffect(() => { load(); }, [load]);

  const rows = useMemo(() => {
    const q = typed.trim().toLowerCase();
    const list = (data?.rows || []).filter((r) => (!kind || r.kind === kind) && (!q || `${r.supplierName} ${r.supplierCode} ${r.stockLabel}`.toLowerCase().includes(q)));
    const key = sort.replace(/^-/, "");
    if (key) list.sort((a, b) => (typeof a[key] === "number" ? a[key] - b[key] : String(a[key]).localeCompare(String(b[key]))) * (sort.startsWith("-") ? -1 : 1));
    return list;
  }, [data, typed, kind, sort]);
  const report = {
    typed, setTyped: (v) => { setTyped(v); setPage(1); }, sort, setSort, page, setPage, limit, setLimit: (v) => { setLimit(v); setPage(1); },
    list: rows.slice((page - 1) * limit, page * limit), paging: { total: rows.length, totalPages: Math.ceil(rows.length / limit) },
    isLoading: !data && !error, isFetching: false, isError: error, refetch: load, asked: typed.trim(),
  };

  const openHistory = async (r) => {
    try {
      setHistory(docOf(await apiClient.get(`/vendor-stock/${idOf(r.supplierId)}/${r.kind}`)));
    } catch (e) {
      toast({ title: "Not read", description: e?.message, status: "error", duration: 5000, isClosable: true });
    }
  };
  const openAsk = (what, r) => {
    setForm({ supplierId: r ? idOf(r.supplierId) : "", kind: r?.kind || "printing_plate", quantity: "", count: r ? String(r.balance) : "" });
    setAsk(what);
  };
  const saved = async (res) => {
    const d = docOf(res);
    setAsk(null);
    toast({ title: "Saved", description: `${d?.stockLabel || "Stock"} at ${d?.supplierName || "the vendor"}: ${n(d?.balance)}`, status: "success", duration: 3000, isClosable: true });
    await load();
  };
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const vendorKind = (
    <SimpleGrid columns={2} spacing={3} mb={2}>
      <FormControl><CustomFormLabel>Vendor</CustomFormLabel>
        <Select size="sm" fontSize="0.8rem" value={form.supplierId} onChange={set("supplierId")} aria-label="Vendor" data-testid="vendor-stock-vendor">
          <option value="">Choose the vendor</option>
          {(data?.vendors || []).map((v) => <option key={idOf(v)} value={idOf(v)}>{v.name}</option>)}
        </Select></FormControl>
      <FormControl><CustomFormLabel>Stock</CustomFormLabel>
        <Select size="sm" fontSize="0.8rem" value={form.kind} onChange={set("kind")} aria-label="Stock" data-testid="vendor-stock-kind">
          {VENDOR_STOCK_KINDS.map(([k, , label]) => <option key={k} value={k}>{label}</option>)}
        </Select></FormControl>
    </SimpleGrid>
  );

  return (
    <Box data-testid="vendor-stock">
      <Helmet><title>Stock at vendors | Parthoffset</title></Helmet>
      <ListReport
        report={report}
        testId="vendor-stock-list"
        search={{ placeholder: "Vendor or stock", label: "Search vendor or stock" }}
        filters={[{ key: "kind", placeholder: "All kinds", label: "Kind", value: kind, onChange: (v) => { setKind(v); setPage(1); }, options: VENDOR_STOCK_KINDS.map(([k, label]) => ({ value: k, label })) }]}
        actions={(
          <>
            {maySend && <CustomButton onClick={() => sendTo(null)} data-testid="vendor-stock-send">Send to vendor</CustomButton>}
            {mayChange && <CustomButton variant="outline" onClick={() => openAsk("add", null)} title="For stock already at the vendor" data-testid="vendor-stock-add">Add stock</CustomButton>}
          </>
        )}
        rowKey={(r) => `${idOf(r.supplierId)}-${r.kind}`}
        rowTestId={() => "vendor-stock-row"}
        onRowClick={openHistory}
        columns={[
          { key: "supplierName", header: "Vendor", sort: "supplierName", render: (r) => r.supplierName },
          { key: "kindLabel", header: "Process", sort: "kindLabel", render: (r) => r.kindLabel },
          { key: "stockLabel", header: "Stock", render: (r) => r.stockLabel },
          { key: "balance", header: "There now", sort: "balance", isNumeric: true, render: (r) => <Text as="span" fontWeight="600" color={r.balance <= 0 ? "red.600" : undefined}>{n(r.balance)}</Text> },
          { key: "added", header: "Added", isNumeric: true, render: (r) => n(r.added) },
          { key: "used", header: "Used", isNumeric: true, render: (r) => n(r.used) },
          { key: "lastAt", header: "Last move", sort: "lastAt", render: (r) => when(r.lastAt) },
        ]}
        rowMenu={(r) => [
          { label: "History", onClick: () => openHistory(r) },
          maySend && { label: "Send to vendor", onClick: () => sendTo(r) },
          mayChange && { label: "Add stock", onClick: () => openAsk("add", r) },
          mayChange && { label: "Put the count right", onClick: () => openAsk("count", r) },
        ].filter(Boolean)}
        empty="No stock of ours kept at a vendor yet: Send to vendor"
      />

      <ReasonDialog
        isOpen={ask === "add"}
        title="Add stock at a vendor"
        prompt="Ours, already at the vendor: each job sent to it uses its pieces."
        placeholder="Note (bill number, how it got there)"
        confirmLabel="Add"
        colorScheme="blue"
        minLength={0}
        validate={() => (!form.supplierId ? "Choose the vendor" : !(Number.isInteger(Number(form.quantity)) && Number(form.quantity) >= 1) ? "How many: a whole number, 1 or more" : "")}
        onClose={() => setAsk(null)}
        onConfirm={async (note) => saved(await apiClient.post("/vendor-stock/add", { supplierId: form.supplierId, kind: form.kind, quantity: Number(form.quantity), note: note || undefined }))}
      >
        {vendorKind}
        <FormControl mb={2}><CustomFormLabel>How many</CustomFormLabel>
          <CustomInput type="number" min={1} value={form.quantity} onChange={set("quantity")} data-testid="vendor-stock-quantity" /></FormControl>
      </ReasonDialog>
      <ReasonDialog
        isOpen={ask === "count"}
        title="Put the count right"
        prompt="What was counted at the vendor; the difference is kept with why."
        placeholder="Why it differs"
        confirmLabel="Save count"
        colorScheme="blue"
        minLength={5}
        validate={() => (!(Number.isInteger(Number(form.count)) && Number(form.count) >= 0) ? "What is there now: a whole number, 0 or more" : "")}
        onClose={() => setAsk(null)}
        onConfirm={async (note) => saved(await apiClient.post("/vendor-stock/count", { supplierId: form.supplierId, kind: form.kind, count: Number(form.count), note }))}
      >
        {vendorKind}
        <FormControl mb={2}><CustomFormLabel>There now</CustomFormLabel>
          <CustomInput type="number" min={0} value={form.count} onChange={set("count")} data-testid="vendor-stock-count" /></FormControl>
      </ReasonDialog>

      <Modal isOpen={!!history} onClose={() => setHistory(null)} size="3xl">
        <ModalOverlay />
        <ModalContent data-testid="vendor-stock-history">
          <ModalHeader fontSize="md">{history ? `${history.stockLabel} at ${history.supplierName}: ${n(history.balance)}` : ""}</ModalHeader>
          <ModalCloseButton />
          <ModalBody pb={5}>
            <Box overflowX="auto">
              <Table size="sm">
                <Thead><Tr><Th {...th}>When</Th><Th {...th}>What</Th><Th {...th} isNumeric>How many</Th><Th {...th}>For</Th><Th {...th}>Note</Th><Th {...th}>By</Th></Tr></Thead>
                <Tbody>
                  {(history?.moves || []).map((m) => (
                    <Tr key={idOf(m)}>
                      <Td {...td}>{when(m.createdAt)}</Td>
                      <Td {...td}>{m.word}</Td>
                      <Td {...td} isNumeric color={m.quantity < 0 ? "red.600" : "green.700"}>{m.quantity > 0 ? `+${n(m.quantity)}` : n(m.quantity)}</Td>
                      <Td {...td}>{DOC_PAGE[m.docType] && m.docId ? <Link as={RouterLink} to={DOC_PAGE[m.docType](idOf(m.docId))} textDecoration="underline">{m.stepNumber}</Link> : m.stepNumber || "—"}</Td>
                      <Td {...td}>{m.note || "—"}</Td>
                      <Td {...td}>{m.byName || "—"}</Td>
                    </Tr>
                  ))}
                </Tbody>
              </Table>
            </Box>
          </ModalBody>
        </ModalContent>
      </Modal>
    </Box>
  );
}
