/**
 * Gate Entry form (#29, #34): the truck at the gate — vehicle, driver, challan, bill, packages and what the
 * challan lists. With a PO the lines are the PO lines; a delivery with no PO (or other items) is unordered and
 * is either linked to a PO or sent back here. "Make GRN" opens the GRN with this entry.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Link as RouterLink, useLocation, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Alert, AlertIcon, Badge, Box, Button, Flex, FormControl, HStack, IconButton, Input, Link, Select, Table, Tbody, Td, Text, Textarea, Th, Thead, Tr } from "@chakra-ui/react";
import { FiPlus, FiTrash2 } from "react-icons/fi";
import { qk, useDocMutation, getErrorMessage } from "../../../api/query";
import { gateEntryService, purchaseOrderService } from "../../../api/services/inventoryModule.service";
import { supplierService } from "../../../api/services";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import { ReasonDialog } from "../components";
import GetItemsFromPos from "../components/GetItemsFromPos";
import { ActivityFeed } from "../../../shared/doc";
import { GATE_STATUS } from "./GateEntry";
import { boughtByWeight, toSheets } from "../pallets/sheets";

/** What is still to come on a PO line, paper in sheets */
const openOf = (l) => {
  const open = Math.max(0, (l.quantity || 0) - (l.receivedQty || 0) - (l.shortClosedQty || 0));
  return boughtByWeight(l) ? { unit: l.stockUom, challanQty: toSheets(l, open) } : { unit: l.unit, challanQty: open };
};
const HEADER = ["vehicleNumber", "driverName", "driverPhone", "transporterName", "lrNumber", "challanNumber", "supplierInvoiceNo"];
const LABEL = { vehicleNumber: "Vehicle no.", driverName: "Driver", driverPhone: "Driver phone", transporterName: "Transporter", lrNumber: "LR / GR no.", challanNumber: "Challan no.", supplierInvoiceNo: "Supplier bill no." };

export default function GateEntryForm({ id: idProp, isReadOnly = false }) {
  const params = useParams();
  const id = idProp || params.id;
  const navigate = useNavigate();
  const location = useLocation();
  const { hasPermission } = usePermission();
  const { showSuccess, showError } = useCustomToast();
  const viewOnly = isReadOnly || location.pathname.includes("/view/");
  const [form, setForm] = useState({ purchaseOrder: "", purchaseOrders: [], supplier: "", supplierName: "", challanDate: "", supplierInvoiceDate: "", numberOfPackages: "", remarks: "", items: [], ...Object.fromEntries(HEADER.map((k) => [k, ""])) });
  const [dialog, setDialog] = useState(null); // 'return' | 'cancel'
  const [linkPo, setLinkPo] = useState("");
  const [saving, setSaving] = useState(false);
  // A double click / burst on "Record at gate" saves once: the ref locks at once (state updates come a render
  // later), and one id per form lets the server return the entry already recorded for a retried request
  const savingRef = useRef(false);
  const newRequestId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `ge-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const requestIdRef = useRef(newRequestId());

  const detail = useQuery({ queryKey: qk.inventory.gateEntry.detail(id), queryFn: async ({ signal }) => (await gateEntryService.getById(id, { signal }))?.data ?? null, enabled: !!id });
  const doc = detail.data;
  useEffect(() => {
    if (!doc) return;
    setForm({
      purchaseOrder: doc.purchaseOrder?._id || doc.purchaseOrder || "", supplier: doc.supplier?._id || doc.supplier || "", supplierName: doc.supplierName || "",
      // The other POs on the same lorry (report 2026-12-01 item 18): the first is purchaseOrder
      purchaseOrders: (doc.purchaseOrders || []).map((p) => String(p._id)).filter((pid) => pid !== String(doc.purchaseOrder?._id || doc.purchaseOrder || "")),
      challanDate: doc.challanDate ? String(doc.challanDate).slice(0, 10) : "", supplierInvoiceDate: doc.supplierInvoiceDate ? String(doc.supplierInvoiceDate).slice(0, 10) : "",
      numberOfPackages: doc.numberOfPackages ?? "", remarks: doc.remarks || "", ...Object.fromEntries(HEADER.map((k) => [k, doc[k] || ""])),
      items: (doc.items || []).map((l) => ({ poItemId: l.poItemId || "", itemName: l.itemName, unit: l.unit, challanQty: l.challanQty })),
    });
  }, [doc]);

  const pos = useQuery({
    queryKey: [...qk.inventory.po.all, "open-for-receipt"],
    // The server decides which POs can receive goods (includes a sent PO whose revision is being prepared)
    queryFn: async () => (await purchaseOrderService.getDropdownForGRN())?.data ?? [],
  });
  const poList = useMemo(() => { const l = pos.data?.data || pos.data?.docs || pos.data || []; return Array.isArray(l) ? l : []; }, [pos.data]);
  const suppliers = useQuery({ queryKey: ["dropdown", "suppliers-gate"], queryFn: async ({ signal }) => (await supplierService.getAll?.({ limit: 500 }, { signal }))?.data ?? [] });
  const supplierList = (() => { const l = suppliers.data?.data || suppliers.data || []; return Array.isArray(l) ? l : []; })();
  const poOf = (poId) => poList.find((p) => String(p._id) === String(poId));
  const editable = !viewOnly && (!doc || doc.entryStatus === "open");
  // What each PO line still has to come (2026-11-26: a gate entry took 10 Kg over, and one stayed open after its PO was all received)
  const chosenPos = [form.purchaseOrder, ...(form.purchaseOrders || [])].filter(Boolean);
  const poOfLine = (poItemId) => chosenPos.map(poOf).find((p) => (p?.items || []).some((x) => String(x._id) === String(poItemId)));
  const dueOf = (poItemId) => {
    const pl = (poOfLine(poItemId)?.items || []).find((x) => String(x._id) === String(poItemId));
    return pl ? openOf(pl).challanQty : null;
  };
  const poDone = !!doc && doc.entryStatus === "open" && !!form.purchaseOrder && !pos.isLoading && !poOf(form.purchaseOrder);
  const { run: act } = useDocMutation((fn, ...args) => fn(...args), { entity: qk.inventory.gateEntry, id, invalidate: "gateEntry" });

  const linesOf = (po) => (po.items || []).map((l) => ({ poItemId: l._id, poNumber: po.poNumber, itemName: l.itemName, ...openOf(l) }));
  // Get items from POs (report 2026-12-01 item 18): more open POs of the same supplier and plant on the same lorry
  const firstPo = poOf(form.purchaseOrder);
  const morePoChoices = firstPo ? poList.filter((p) => String(p._id) !== String(form.purchaseOrder) && !(form.purchaseOrders || []).includes(String(p._id))
    && String(p.supplier?._id || p.supplier) === String(firstPo.supplier?._id || firstPo.supplier) && (!p.plantId || !firstPo.plantId || String(p.plantId) === String(firstPo.plantId))) : [];
  const addPo = (poId) => {
    const po = poOf(poId);
    if (!po) return;
    setForm((f) => ((f.purchaseOrders || []).includes(String(po._id)) ? f : { ...f, purchaseOrders: [...(f.purchaseOrders || []), String(po._id)], items: [...f.items, ...linesOf(po)] }));
  };
  const dropPo = (poId) => {
    const po = poOf(poId);
    const ids = new Set((po?.items || []).map((l) => String(l._id)));
    setForm((f) => ({ ...f, purchaseOrders: (f.purchaseOrders || []).filter((x) => x !== String(poId)), items: f.items.filter((l) => !ids.has(String(l.poItemId))) }));
  };
  const choosePo = (poId) => {
    const po = poOf(poId);
    setForm((f) => ({ ...f, purchaseOrder: poId, purchaseOrders: [], supplier: po ? po.supplier?._id || po.supplier : f.supplier, items: po ? (po.items || []).map((l) => ({ poItemId: l._id, itemName: l.itemName, ...openOf(l) })) : [] }));
  };
  const payload = () => ({
    ...Object.fromEntries(HEADER.map((k) => [k, form[k] || null])),
    purchaseOrder: form.purchaseOrder || null, supplier: form.supplier || null, supplierName: form.supplierName || null,
    ...(form.purchaseOrder ? { purchaseOrders: form.purchaseOrders || [] } : {}),
    challanDate: form.challanDate ? new Date(form.challanDate).toISOString() : null, supplierInvoiceDate: form.supplierInvoiceDate ? new Date(form.supplierInvoiceDate).toISOString() : null,
    numberOfPackages: form.numberOfPackages === "" ? null : parseInt(form.numberOfPackages, 10), remarks: form.remarks || null,
    items: form.items.filter((l) => l.itemName || l.poItemId).map((l) => ({ poItemId: l.poItemId || null, itemName: l.itemName || null, unit: l.unit || null, challanQty: Number(l.challanQty) || 0 })),
    ...(doc?.__v !== undefined ? { __v: doc.__v } : {}),
  });
  const save = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const res = id ? await act(gateEntryService.update, id, payload()) : await act(gateEntryService.create, { ...payload(), clientRequestId: requestIdRef.current });
      const saved = res?.data?.data || res?.data;
      // Saved: a next "Record at gate" from this form is a new delivery
      if (!id) requestIdRef.current = newRequestId();
      showSuccess("Recorded", saved.unordered ? `${saved.gateEntryNumber}: unordered delivery — link a PO or send it back` : saved.gateEntryNumber);
      navigate("/admin/inventory/gate-entry");
    } catch (e) { showError("Could not save", getErrorMessage(e, "Save failed")); } finally { savingRef.current = false; setSaving(false); }
  };
  const doLink = async () => {
    const po = poOf(linkPo);
    if (!po) return;
    try {
      // Each challan line mapped to the PO line of the same item (by name); the server refuses a line not on the PO
      const items = form.items.map((l) => ({ ...l, poItemId: (po.items || []).find((p) => String(p.itemName).trim().toLowerCase() === String(l.itemName).trim().toLowerCase())?._id || null, challanQty: Number(l.challanQty) || 0 }));
      await act(gateEntryService.linkPo, id, { purchaseOrder: po._id, items });
      showSuccess("Linked", po.poNumber);
      detail.refetch();
    } catch (e) { showError("Could not link", getErrorMessage(e, "Link failed")); }
  };

  return (
    <Box p={4}>
      <Flex justify="space-between" align="center" mb={3} wrap="wrap" gap={2}>
        <HStack>
          <Text fontSize="lg" fontWeight="semibold">{doc ? doc.gateEntryNumber : "New Gate Entry"}</Text>
          {doc && (() => { const [c, l] = GATE_STATUS[doc.entryStatus] || ["gray", doc.entryStatus]; return <Badge colorScheme={c}>{l}</Badge>; })()}
          {doc?.unordered && <Badge colorScheme="red">Unordered</Badge>}
          {/* Received: its GRN, the next document, linked (ERP deep dive 2026-12-22: forward link on every page) */}
          {doc?.grn?._id && <Link as={RouterLink} to={`/admin/inventory/grn/${doc.grn._id}`} fontSize="sm" color="fg.link" data-testid="gate-grn">{doc.grn.grnNumber || "GRN"}</Link>}
        </HStack>
        <HStack>
          {editable && <Button size="sm" colorScheme="green" onClick={save} isLoading={saving}>{id ? "Save" : "Record at gate"}</Button>}
          {doc?.entryStatus === "open" && !doc.unordered && hasPermission("grn_create") && !viewOnly && (
            <Button size="sm" colorScheme="blue" onClick={() => navigate(`/admin/inventory/grn/create?gateEntry=${doc._id}&poId=${doc.purchaseOrder?._id || doc.purchaseOrder}${(doc.purchaseOrders || []).length > 1 ? `&morePos=${(doc.purchaseOrders || []).map((p) => p._id).filter((pid) => String(pid) !== String(doc.purchaseOrder?._id || doc.purchaseOrder)).join(",")}` : ""}`)}>Make GRN</Button>
          )}
          {doc?.entryStatus === "open" && !viewOnly && <Button size="sm" variant="outline" colorScheme="orange" onClick={() => setDialog("return")}>Send back</Button>}
          {doc?.entryStatus === "open" && !viewOnly && <Button size="sm" variant="outline" colorScheme="red" onClick={() => setDialog("cancel")}>Cancel</Button>}
        </HStack>
      </Flex>
      {doc?.unordered && doc.entryStatus === "open" && !viewOnly && (
        <Alert status="warning" mb={3} fontSize="sm" alignItems="center">
          <AlertIcon />
          <Box flex="1">Not on a purchase order (or not all on it). Link it to the PO it belongs to, or send it back at the gate.</Box>
          <HStack>
            <Select size="xs" w="220px" value={linkPo} placeholder="Choose PO" onChange={(e) => setLinkPo(e.target.value)}>
              {poList.filter((p) => !doc.supplier || String(p.supplier?._id || p.supplier) === String(doc.supplier?._id || doc.supplier)).map((p) => <option key={p._id} value={p._id}>{p.poNumber}</option>)}
            </Select>
            <Button size="xs" colorScheme="blue" isDisabled={!linkPo} onClick={doLink}>Link PO</Button>
          </HStack>
        </Alert>
      )}
      {doc?.stranded && (viewOnly || !poDone) && <Alert status="warning" mb={3} fontSize="sm" data-testid="gate-stranded"><AlertIcon />{doc.stranded}</Alert>}
      {poDone && !viewOnly && (
        <Alert status="warning" mb={3} fontSize="sm" data-testid="gate-po-done"><AlertIcon />{`${doc.purchaseOrder?.poNumber ?? "Its PO"} has nothing left to receive: these goods are more than ordered. Send them back, or cancel this entry if they never came.`}</Alert>
      )}
      {doc?.returnReason && <Alert status="info" mb={3} fontSize="sm"><AlertIcon />{doc.entryStatus === "returned" ? "Sent back" : "Cancelled"}: {doc.returnReason}</Alert>}

      <Flex gap={4} wrap="wrap" mb={4}>
        <FormControl maxW="260px"><CustomFormLabel>Purchase Order</CustomFormLabel>
          <Select size="sm" value={form.purchaseOrder} isDisabled={!editable} placeholder="No PO (unordered delivery)" onChange={(e) => choosePo(e.target.value)}>
            {poList.map((p) => <option key={p._id} value={p._id}>{p.poNumber} · {p.supplier?.supplierName || ""}</option>)}
          </Select>
        </FormControl>
        {/* ERPNext's Get Items From ▸ Purchase Order: more open POs of this supplier and plant on the same lorry */}
        {form.purchaseOrder && (editable || (form.purchaseOrders || []).length > 0) && (
          <FormControl maxW="420px" alignSelf="flex-end">
            <GetItemsFromPos
              testId="gate-more-pos" isDisabled={!editable} choices={morePoChoices}
              chosen={(form.purchaseOrders || []).map((pid) => ({ _id: pid, poNumber: poOf(pid)?.poNumber || (doc?.purchaseOrders || []).find((p) => String(p._id) === pid)?.poNumber }))}
              onGet={(ids) => ids.forEach(addPo)} onRemove={dropPo}
            />
          </FormControl>
        )}
        {!form.purchaseOrder && (
          <>
            <FormControl maxW="240px"><CustomFormLabel>Supplier</CustomFormLabel>
              <Select size="sm" value={form.supplier} isDisabled={!editable} placeholder="Choose (or type the name)" onChange={(e) => setForm((f) => ({ ...f, supplier: e.target.value }))}>
                {supplierList.map((s) => <option key={s._id} value={s._id}>{s.supplierName}</option>)}
              </Select>
            </FormControl>
            {!form.supplier && <FormControl maxW="220px"><CustomFormLabel>Name on the challan</CustomFormLabel><Input size="sm" value={form.supplierName} isReadOnly={!editable} onChange={(e) => setForm((f) => ({ ...f, supplierName: e.target.value }))} /></FormControl>}
          </>
        )}
        {/* Not editable any more: an empty field says nothing, so it is not shown (as ERPNext's hide_empty_read_only_fields) */}
        {HEADER.filter((k) => editable || String(form[k] ?? "").trim()).map((k) => (
          <FormControl key={k} maxW="180px"><CustomFormLabel>{LABEL[k]}</CustomFormLabel><Input size="sm" value={form[k]} isReadOnly={!editable} onChange={(e) => setForm((f) => ({ ...f, [k]: e.target.value }))} /></FormControl>
        ))}
        {(editable || form.challanDate) && <FormControl maxW="160px"><CustomFormLabel>Challan date</CustomFormLabel><Input size="sm" type="date" value={form.challanDate} isReadOnly={!editable} onChange={(e) => setForm((f) => ({ ...f, challanDate: e.target.value }))} /></FormControl>}
        {(editable || Number(form.numberOfPackages) > 0) && <FormControl maxW="120px"><CustomFormLabel>Packages</CustomFormLabel><Input size="sm" type="number" min="0" value={form.numberOfPackages} isReadOnly={!editable} onChange={(e) => setForm((f) => ({ ...f, numberOfPackages: e.target.value }))} /></FormControl>}
      </Flex>

      <Text fontWeight="medium" fontSize="sm" mb={1}>On the challan</Text>
      <Table size="sm">
        <Thead><Tr>{(form.purchaseOrders || []).length > 0 && <Th>PO</Th>}<Th>Item</Th><Th>Unit</Th><Th isNumeric>Challan qty</Th>{editable && !form.purchaseOrder && <Th />}</Tr></Thead>
        <Tbody>
          {form.items.map((l, i) => {
            const set = (patch) => setForm((f) => ({ ...f, items: f.items.map((x, k) => (k === i ? { ...x, ...patch } : x)) }));
            return (
              <Tr key={i}>
                {(form.purchaseOrders || []).length > 0 && <Td>{l.poNumber || poOfLine(l.poItemId)?.poNumber || ""}</Td>}
                <Td>{form.purchaseOrder || !editable ? l.itemName : <Input size="sm" value={l.itemName} onChange={(e) => set({ itemName: e.target.value })} />}</Td>
                <Td>{form.purchaseOrder || !editable ? l.unit : <Input size="sm" w="80px" value={l.unit || ""} onChange={(e) => set({ unit: e.target.value })} />}</Td>
                <Td isNumeric>
                  <Input size="sm" type="number" min="0" w="110px" textAlign="right" value={l.challanQty} isReadOnly={!editable} onChange={(e) => set({ challanQty: e.target.value })} />
                  {l.poItemId && dueOf(l.poItemId) !== null && Number(l.challanQty) > dueOf(l.poItemId) + 0.0005 && (
                    <Text fontSize="xs" color="indicator.orange.fg" mt={1} data-testid="gate-over">{`${Math.round((Number(l.challanQty) - dueOf(l.poItemId)) * 1000) / 1000} more than still due (${dueOf(l.poItemId)}): the GRN takes at most ${dueOf(l.poItemId)}`}</Text>
                  )}
                </Td>
                {editable && !form.purchaseOrder && <Td><IconButton size="xs" variant="ghost" colorScheme="red" icon={<FiTrash2 />} aria-label="Remove" onClick={() => setForm((f) => ({ ...f, items: f.items.filter((_, k) => k !== i) }))} /></Td>}
              </Tr>
            );
          })}
          {!form.items.length && <Tr><Td colSpan={4}><Text fontSize="sm" color="fg.subtle">{form.purchaseOrder ? "Loading the PO…" : "Add what the challan lists."}</Text></Td></Tr>}
        </Tbody>
      </Table>
      {editable && !form.purchaseOrder && <Button size="xs" mt={2} variant="outline" leftIcon={<FiPlus />} onClick={() => setForm((f) => ({ ...f, items: [...f.items, { itemName: "", unit: "", challanQty: "" }] }))}>Add line</Button>}
      {(editable || String(form.remarks ?? "").trim()) && <FormControl mt={4} maxW="640px"><CustomFormLabel>Remarks</CustomFormLabel><Textarea size="sm" rows={2} value={form.remarks} isReadOnly={!editable} onChange={(e) => setForm((f) => ({ ...f, remarks: e.target.value }))} /></FormControl>}
      {/* Who recorded / changed the challan or vehicle, linked the PO, received it on a GRN, sent the truck back */}
      {doc && <Box mt={6}><ActivityFeed docType="gateEntry" docId={id} queryKey={[...qk.inventory.gateEntry.detail(id), "activity"]} /></Box>}

      <ReasonDialog isOpen={dialog === "return"} title={`Send ${doc?.gateEntryNumber} back?`} prompt="The delivery is refused at the gate: nothing is received or put in stock." placeholder="e.g. not ordered, wrong item" confirmLabel="Send back" colorScheme="orange" onConfirm={async (reason) => { await act(gateEntryService.returnAtGate, id, { reason }); showSuccess("Sent back", `${doc?.gateEntryNumber} was refused at the gate`); setDialog(null); detail.refetch(); }} onClose={() => setDialog(null)} />
      <ReasonDialog isOpen={dialog === "cancel"} title={`Cancel ${doc?.gateEntryNumber}?`} prompt="The entry was made by mistake." confirmLabel="Cancel entry" onConfirm={async (reason) => { await act(gateEntryService.cancel, id, { reason }); showSuccess("Cancelled", `${doc?.gateEntryNumber} was cancelled`); setDialog(null); detail.refetch(); }} onClose={() => setDialog(null)} />
    </Box>
  );
}
