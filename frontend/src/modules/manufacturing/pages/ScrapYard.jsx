import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Box, FormControl, HStack, Input, Link, Select, SimpleGrid, Table, Tag, Tbody, Td, Text, Th, Thead, Tooltip, Tr } from "@chakra-ui/react";
import { CloseIcon } from "@chakra-ui/icons";
import apiClient from "../../../api/client";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import CustomButton from "../../../shared/components/forms/CustomButton";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomIconButton from "../../../shared/components/forms/CustomIconButton";
import { ReasonDialog } from "../../../shared/doc";
import { formatDate } from "../../../shared/doc/format.js";
import { StatusTabs } from "../../../shared/list/StatusParts";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { usePermission } from "../../../hooks/usePermission";
import { SCRAP_TABS } from "../woWords";
import { dayIn } from "../../../utils/companyTime";

const idOf = (x) => x?._id ?? x?.id;
const box = { size: "sm", fontSize: "0.8rem" };
const today = () => dayIn();
const n3 = (v) => Number(v ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 3 });
const tabOf = (r) => (r.status === "cancelled" ? "cancelled" : r.kind === "note" ? "in" : "out");

/**
 * The Scrap Yard (Architecture Flow V3.1: scrap declaration, scrap location stock, scrap ledger, scrap sale). On top
 * what is in the yard now; under it every Scrap Note (scrap in, by weight: a work order's waste or scrap from elsewhere)
 * and Scrap Sale (scrap out to a buyer). Declare scrap and Sell scrap post at once; a mistake is cancelled with why.
 * Opened from a Work Order's Declare scrap button it shows that job's waste worked out by weight beside the box for
 * what the bin weighed. The Job Sheet Preparation list's look
 */
export default function ScrapYard() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { hasPermission } = usePermission();
  const { showSuccess } = useCustomToast();
  const mayDeclare = hasPermission("scrap_declare");
  const maySell = hasPermission("scrap_sell");
  const [tab, setTab] = useState("all");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [head, setHead] = useState({ counts: {}, stock: [] });
  const [reload, setReload] = useState(0);
  const [opts, setOpts] = useState({ items: [], defaultItemId: "", stock: [] });
  const [note, setNote] = useState(null); // { woId?, est?, itemId, quantity, noteDate }
  const [sale, setSale] = useState(null); // { itemId, buyer, quantity, rate, saleDate, vehicleNo }
  const [undo, setUndo] = useState(null);
  const loadHead = useCallback(() => {
    apiClient.get("/scrap?limit=1").then((res) => setHead({ counts: res?.data?.counts || {}, stock: res?.data?.stock || [] })).catch(() => setHead({ counts: {}, stock: [] }));
  }, []);
  useEffect(() => { loadHead(); }, [loadHead, reload]);
  const withOptions = useCallback(async () => { const res = await apiClient.get("/scrap/options"); setOpts(res.data); return res.data; }, []);
  const openNote = useCallback(async (woId) => {
    const o = await withOptions();
    const est = woId ? (await apiClient.get(`/scrap/estimate/${woId}`)).data : null;
    setNote({ woId: woId || "", est, theirs: est?.owner ? est.owner.all : false, itemId: idOf({ id: o.defaultItemId }), quantity: est?.leftKg ? String(est.leftKg) : "", noteDate: today() });
  }, [withOptions]);
  const openSale = async () => {
    const o = await withOptions();
    const first = o.stock[0];
    setSale({ itemId: first ? first.itemId : o.defaultItemId, buyer: first?.owner || "", quantity: first ? String(first.quantity) : "", rate: "", saleDate: today(), vehicleNo: "" });
  };
  // From a Work Order's Declare scrap button
  const wo = params.get("wo");
  useEffect(() => {
    if (!wo || !mayDeclare) return;
    openNote(wo);
    setParams({}, { replace: true });
  }, [wo, mayDeclare, openNote, setParams]);
  const tabs = Object.fromEntries(Object.entries(SCRAP_TABS).map(([k, t]) => [k, { ...t, label: head.counts[k] === undefined ? t.label : `${t.label} (${head.counts[k]})` }]));
  const style = { height: "1.5rem", fontSize: "0.75rem" };
  const inYard = (itemId) => head.stock.concat(opts.stock).find((s) => s.itemId === itemId)?.quantity ?? 0;
  // A customer's own scrap is given back to them, never sold
  const ownerOfStock = (itemId) => head.stock.concat(opts.stock).find((s) => s.itemId === itemId)?.owner || null;
  const saleOwner = sale ? ownerOfStock(sale.itemId) : null;
  const done = () => { setReload((n) => n + 1); };
  const td = { fontSize: "0.75rem", py: 1, px: 2 };

  return (
    <Box data-testid="scrap-yard">
      <Helmet><title>Scrap Yard | Parthoffset</title></Helmet>
      <HStack spacing={3} px={4} pt={3} pb={1} align="stretch" wrap="wrap" data-testid="scrap-stock">
        {head.stock.length === 0 && <Box bg="white" borderRadius="md" px={4} py={2} fontSize="0.8rem" color="gray.500">The scrap yard is empty</Box>}
        {head.stock.map((s) => (
          <Box key={`${s.itemId}-${s.plantId}`} bg="white" borderRadius="md" px={4} py={2} borderLeft="4px solid #FFA800">
            <Text fontSize="0.7rem" color="gray.500">{s.itemName} in the yard{s.owner ? ` (${s.owner}'s own)` : ""}</Text>
            <Text fontSize="1.1rem" fontWeight="bold">{n3(s.quantity)} {s.uom}</Text>
          </Box>
        ))}
      </HStack>
      <ListingLayout
        url="/scrap"
        searchFields={["number"]}
        preFilters={tab === "all" ? undefined : { tab: { $in: [tab] } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        jobSheetStyle
        reload={reload}
        columns={[
          { name: "Number", value: "number", render: (r) => <b>{r.number}</b> },
          { name: "Day", value: "date", render: (r) => formatDate(r.date) },
          { name: "In / Out", value: "kind", render: (r) => <Tag size="sm" variant="solid" bg={SCRAP_TABS[tabOf(r)]?.color} color="white" whiteSpace="nowrap" data-state={tabOf(r)}>{r.status === "cancelled" ? "Cancelled" : r.kind === "note" ? "In" : r.givenBack ? "Given back" : "Sold"}</Tag> },
          { name: "Scrap", value: "itemName", render: (r) => r.itemName },
          { name: "Weight", value: "quantity", render: (r) => <Text as="span" fontWeight="semibold">{r.kind === "sale" ? "−" : "+"}{n3(r.quantity)} {r.uom}</Text> },
          { name: "From / To", value: "party", render: (r) => (r.kind === "sale" ? r.party : r.woNumber ? <Link color="blue.500" onClick={() => navigate(`/admin/work-order/view/${r.woId}`)}>{r.woNumber}</Link> : "Other scrap") },
          { name: "Worked out", value: "estimatedQty", render: (r) => (r.estimatedQty === null || r.estimatedQty === undefined ? "-" : `${n3(r.estimatedQty)} ${r.uom}`) },
          { name: "Price a unit", value: "rate", render: (r) => (r.kind === "sale" && r.rate ? n3(r.rate) : "-") },
          { name: "Vehicle", value: "vehicleNo", render: (r) => r.vehicleNo || "-" },
          { name: "Note", value: "note", render: (r) => r.note || "-" },
        ]}
        extraButtons={(
          <>
            <StatusTabs tabs={tabs} tab={tab} onTab={setTab} testId="scrap-tabs" />
            {mayDeclare && <CustomButton onClick={() => openNote("")} style={style} data-testid="scrap-declare">Declare scrap</CustomButton>}
            {maySell && (
              <Tooltip label={head.stock.length ? "" : "The scrap yard is empty"} shouldWrapChildren>
                <CustomButton onClick={openSale} isDisabled={!head.stock.length} style={style} data-testid="scrap-sell">Sell scrap</CustomButton>
              </Tooltip>
            )}
          </>
        )}
        createPermission={false}
        updatePermission={false}
        deletePermission={false}
        viewPermission={false}
        hideRowActionsCondition={(r) => r.status === "cancelled" || !(r.kind === "note" ? mayDeclare : maySell)}
        renderExtraActions={(r) => (r.status !== "cancelled" && (r.kind === "note" ? mayDeclare : maySell) ? (
          <Tooltip label="Cancel" closeOnClick shouldWrapChildren>
            <CustomIconButton designType={3} icon={<CloseIcon color="#F64E60" boxSize={2.5} />} onClick={() => setUndo(r)} aria-label="Cancel" size="sm" data-testid={`scrap-cancel-${r.number}`} />
          </Tooltip>
        ) : null)}
        moduleName="scrap"
      />
      <ReasonDialog
        isOpen={!!note}
        title={note?.est ? `Declare scrap: ${note.est.woNumber}` : "Declare scrap"}
        size={note?.est ? "2xl" : "md"}
        placeholder={note?.woId ? "Note (optional)" : "What scrap it is (e.g. old plates, damaged board)"}
        confirmLabel="Into the scrap yard"
        colorScheme="blue"
        minLength={note?.woId ? 0 : 3}
        validate={() => (!(Number(note?.quantity) > 0) ? "Give what the bin weighed" : !note?.theirs && !note?.itemId ? "Choose the scrap" : "")}
        onClose={() => setNote(null)}
        onConfirm={async (said) => {
          await apiClient.post("/scrap/notes", { woId: note.woId || null, ...(note.est?.owner ? { theirs: note.theirs } : {}), itemId: note.theirs ? null : note.itemId, quantity: Number(note.quantity), noteDate: note.noteDate, note: said || null });
          setNote(null); setTab("all"); done();
          showSuccess("Done", `${Number(note.quantity)} Kg put into the scrap yard`);
        }}
      >
        {note && (
          <>
            {note.est && (
              <Box mb={2} data-testid="scrap-estimate">
                <Table size="sm">
                  <Thead><Tr><Th {...td}>Operation</Th><Th {...td} isNumeric>Waste</Th><Th {...td} isNumeric>Final scrap</Th><Th {...td} isNumeric>Worked out</Th><Th {...td} isNumeric bg="#FFF9E6">Reusable waste, stays</Th></Tr></Thead>
                  <Tbody>
                    {note.est.lines.map((l) => <Tr key={l.seq}><Td {...td}>{l.seq} {l.label}</Td><Td {...td} isNumeric>{n3(l.waste)} {l.unit}</Td><Td {...td} isNumeric>{n3(l.scrap)} {l.unit}</Td><Td {...td} isNumeric>{l.kg === null ? "-" : `${n3(l.kg)} Kg`}</Td><Td {...td} isNumeric bg="#FFF9E6">{l.reusable ? `${n3(l.reusable)} ${l.unit}` : "-"}</Td></Tr>)}
                    {!note.est.lines.length && <Tr><Td {...td} colSpan={5}>No waste or scrap is recorded on its operations yet</Td></Tr>}
                  </Tbody>
                </Table>
                <Text fontSize="0.75rem" mt={1}>
                  {note.est.weighable ? `Worked out ${n3(note.est.totalKg)} Kg · declared ${n3(note.est.declaredKg)} Kg · left ${n3(note.est.leftKg)} Kg` : `Its paper has no size or GSM, so no weight is worked out · declared ${n3(note.est.declaredKg)} Kg`}
                </Text>
              </Box>
            )}
            <SimpleGrid columns={3} spacing={2} mb={2}>
              {note.est?.owner && <FormControl><CustomFormLabel>Scrap belongs to</CustomFormLabel>
                <Select {...box} value={note.theirs ? "theirs" : "ours"} isDisabled={note.est.owner.all} onChange={(e) => setNote((x) => ({ ...x, theirs: e.target.value === "theirs" }))} aria-label="Scrap belongs to">
                  <option value="theirs">{note.est.owner.name}</option>{!note.est.owner.all && <option value="ours">Us</option>}
                </Select></FormControl>}
              {!note.theirs && <FormControl><CustomFormLabel>Scrap</CustomFormLabel>
                <Select {...box} value={note.itemId} onChange={(e) => setNote((x) => ({ ...x, itemId: e.target.value }))} aria-label="Scrap">
                  {opts.items.filter((i) => !i.owner || !note.woId).map((i) => <option key={idOf(i)} value={idOf(i)}>{i.name} ({i.uom})</option>)}
                </Select></FormControl>}
              <FormControl><CustomFormLabel>The bin weighed</CustomFormLabel>
                <Input {...box} type="number" min={0} step="0.001" value={note.quantity} onChange={(e) => setNote((x) => ({ ...x, quantity: e.target.value }))} aria-label="The bin weighed" /></FormControl>
              <FormControl><CustomFormLabel>Day</CustomFormLabel>
                <Input {...box} type="date" max={today()} value={note.noteDate} onChange={(e) => setNote((x) => ({ ...x, noteDate: e.target.value }))} aria-label="Day" /></FormControl>
            </SimpleGrid>
          </>
        )}
      </ReasonDialog>
      <ReasonDialog
        isOpen={!!sale}
        title={saleOwner ? `Give back to ${saleOwner}` : "Sell scrap"}
        placeholder="Note (optional)"
        confirmLabel={saleOwner ? "Given back" : "Sold"}
        colorScheme="blue"
        minLength={0}
        validate={() => (!sale?.buyer.trim() ? "Who buys it?" : !(Number(sale?.quantity) > 0) ? "Give what is sold" : Number(sale.quantity) > inYard(sale.itemId) ? `Only ${n3(inYard(sale.itemId))} is in the yard` : "")}
        onClose={() => setSale(null)}
        onConfirm={async (said) => {
          await apiClient.post("/scrap/sales", { itemId: sale.itemId, buyer: sale.buyer, quantity: Number(sale.quantity), rate: sale.rate === "" ? null : Number(sale.rate), saleDate: sale.saleDate, vehicleNo: sale.vehicleNo || null, note: said || null });
          setSale(null); setTab("all"); done();
          showSuccess("Done", `${Number(sale.quantity)} Kg ${saleOwner ? `given back to ${sale.buyer}` : `sold to ${sale.buyer}`}`);
        }}
      >
        {sale && (
          <SimpleGrid columns={3} spacing={2} mb={2}>
            <FormControl><CustomFormLabel>Scrap</CustomFormLabel>
              <Select {...box} value={sale.itemId} onChange={(e) => setSale((x) => ({ ...x, itemId: e.target.value, quantity: String(inYard(e.target.value) || ""), buyer: ownerOfStock(e.target.value) || (ownerOfStock(x.itemId) ? "" : x.buyer), rate: ownerOfStock(e.target.value) ? "" : x.rate }))} aria-label="Scrap">
                {opts.stock.map((s) => <option key={s.itemId} value={s.itemId}>{s.itemName}: {n3(s.quantity)} {s.uom}</option>)}
              </Select></FormControl>
            <FormControl><CustomFormLabel>{saleOwner ? "Goes back to" : "Buyer"}</CustomFormLabel>
              <Input {...box} value={sale.buyer} maxLength={200} isReadOnly={!!saleOwner} onChange={(e) => setSale((x) => ({ ...x, buyer: e.target.value }))} aria-label="Buyer" /></FormControl>
            <FormControl><CustomFormLabel>{saleOwner ? "Weight" : "Weight sold"}</CustomFormLabel>
              <Input {...box} type="number" min={0} step="0.001" value={sale.quantity} onChange={(e) => setSale((x) => ({ ...x, quantity: e.target.value }))} aria-label="Weight sold" /></FormControl>
            {!saleOwner && <FormControl><CustomFormLabel>Price a unit (optional)</CustomFormLabel>
              <Input {...box} type="number" min={0} step="0.01" value={sale.rate} onChange={(e) => setSale((x) => ({ ...x, rate: e.target.value }))} aria-label="Price a unit" /></FormControl>}
            <FormControl><CustomFormLabel>Day</CustomFormLabel>
              <Input {...box} type="date" max={today()} value={sale.saleDate} onChange={(e) => setSale((x) => ({ ...x, saleDate: e.target.value }))} aria-label="Sale day" /></FormControl>
            <FormControl><CustomFormLabel>Vehicle</CustomFormLabel>
              <Input {...box} value={sale.vehicleNo} maxLength={30} onChange={(e) => setSale((x) => ({ ...x, vehicleNo: e.target.value }))} aria-label="Vehicle" /></FormControl>
          </SimpleGrid>
        )}
      </ReasonDialog>
      <ReasonDialog
        isOpen={!!undo}
        title={`Cancel ${undo?.number || ""}`}
        prompt={undo ? `${n3(undo.quantity)} ${undo.uom} of ${undo.itemName} ${undo.kind === "note" ? "leave the scrap yard again" : "come back into the scrap yard"}.` : ""}
        placeholder="Why it is cancelled"
        confirmLabel="Cancel it"
        minLength={5}
        onClose={() => setUndo(null)}
        onConfirm={async (reason) => { await apiClient.post(`/scrap/${undo.kind === "note" ? "notes" : "sales"}/${idOf(undo)}/cancel`, { reason }); setUndo(null); done(); }}
      />
    </Box>
  );
}
