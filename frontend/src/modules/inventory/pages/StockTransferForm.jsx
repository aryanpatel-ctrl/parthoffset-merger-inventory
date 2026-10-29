/**
 * Stock Transfer form (#58): choose the purpose, the bins and the lots to move; Post moves the stock (ledger pair
 * per line); a posted transfer is cancelled by reversal.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Badge, Box, Button, Flex, FormControl, HStack, IconButton, Input, Select, Table, Tbody, Td, Text, Textarea, Th, Thead, Tr } from "@chakra-ui/react";
import { FiPlus, FiTrash2 } from "react-icons/fi";
import { qk, useDocMutation, getErrorMessage } from "../../../api/query";
import { stockTransferService, inventoryStockService, inventoryLocationService } from "../../../api/services/inventoryModule.service";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import { formatDateForInput, getTodayForInput } from "../../../utils/dateHelpers";
import { ReasonDialog } from "../components";

const PURPOSES = [
  ["putaway", "Putaway (receiving bin → storage)"],
  ["transfer", "Transfer between bins"],
  ["release_from_quarantine", "Release from quarantine"],
  ["scrap", "Scrap (write off)"],
];
const HELD = ["quarantine", "scrap", "at_vendor", "in_transit"];
/** One id per form submission (sent as clientRequestId): a double click / retry gets the transfer already created */
const newRequestId = () => (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
  ? crypto.randomUUID()
  : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);

export default function StockTransferForm({ id: idProp, isReadOnly = false }) {
  const params = useParams();
  const id = idProp || params.id;
  const navigate = useNavigate();
  const location = useLocation();
  const { hasPermission } = usePermission();
  const { showSuccess, showError } = useCustomToast();
  const viewOnly = isReadOnly || location.pathname.includes("/view/");

  const [form, setForm] = useState({ purpose: "putaway", fromLocation: "", toLocation: "", reason: "", transferDate: getTodayForInput(), items: [] });
  const [doc, setDoc] = useState(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  // Double submit guard: this form's create id (regenerated only after a create went through), a synchronous lock
  // (a second click in the same frame does not see `saving` yet), and the draft a "save and post" already created
  // (when its post failed, the next click updates that draft instead of creating another)
  const requestIdRef = useRef(newRequestId());
  const busyRef = useRef(false);
  const createdRef = useRef(null);

  const detail = useQuery({
    queryKey: qk.inventory.stockTransfer.detail(id),
    queryFn: async ({ signal }) => (await stockTransferService.getById(id, { signal }))?.data ?? null,
    enabled: !!id,
  });
  useEffect(() => {
    const d = detail.data;
    if (!d) return;
    setDoc(d);
    setForm({
      purpose: d.purpose, fromLocation: d.fromLocation?._id || d.fromLocation || "", toLocation: d.toLocation?._id || d.toLocation || "",
      reason: d.reason || "", transferDate: d.transferDate ? formatDateForInput(d.transferDate) : "",
      items: (d.items || []).map((l) => ({ inventoryStock: l.inventoryStock?._id || l.inventoryStock, itemName: l.itemName, batchNumber: l.batchNumber, unit: l.unit, quantity: l.quantity, available: null })),
    });
  }, [detail.data]);

  const locations = useQuery({ queryKey: ["dropdown", "/inventory/locations", "transfer"], queryFn: async ({ signal }) => (await inventoryLocationService.getAll({ limit: 500 }, { signal }))?.data ?? [] });
  const bins = useMemo(() => { const list = locations.data?.data || locations.data || []; return Array.isArray(list) ? list : []; }, [locations.data]);
  const stock = useQuery({
    queryKey: [...qk.inventory.stock.all, "for-transfer", form.fromLocation || "any"],
    queryFn: async ({ signal }) => (await inventoryStockService.getAll({ limit: 1000, ...(form.fromLocation ? { location: form.fromLocation } : {}) }, { signal }))?.data ?? [],
  });
  const lots = useMemo(() => {
    const list = stock.data?.data || stock.data || [];
    return (Array.isArray(list) ? list : []).filter((s) => (s.quantity || 0) > 0 && (!form.fromLocation || String(s.location?._id || s.location || "") === String(form.fromLocation)));
  }, [stock.data, form.fromLocation]);

  const editable = !viewOnly && (!doc || doc.transferStatus === "draft");
  const isScrap = form.purpose === "scrap";
  // Never into a quarantine / scrap / at-vendor / in-transit bin: goods go there only through their own document
  // (QC rejection, scrap, job work); the server refuses it (stockTransfer.service)
  const destinationBins = bins.filter((b) => !HELD.includes(b.locationType));

  const setLine = (i, patch) => setForm((f) => ({ ...f, items: f.items.map((l, k) => (k === i ? { ...l, ...patch } : l)) }));
  const addLine = () => setForm((f) => ({ ...f, items: [...f.items, { inventoryStock: "", quantity: "" }] }));
  const pickLot = (i, stockId) => {
    const lot = lots.find((s) => String(s._id) === String(stockId));
    setLine(i, { inventoryStock: stockId, itemName: lot?.itemName, batchNumber: lot?.batchNumber, unit: lot?.unit, available: lot ? (lot.quantity || 0) - (lot.reservedQty || 0) : null, quantity: lot ? (lot.quantity || 0) - (lot.reservedQty || 0) : "" });
  };

  const payload = () => ({
    purpose: form.purpose, fromLocation: form.fromLocation || null, toLocation: isScrap ? null : form.toLocation || null,
    reason: form.reason || null, transferDate: form.transferDate ? new Date(form.transferDate).toISOString() : undefined,
    items: form.items.filter((l) => l.inventoryStock && Number(l.quantity) > 0).map((l) => ({ inventoryStock: l.inventoryStock, quantity: Number(l.quantity) })),
    ...(doc?.__v !== undefined ? { __v: doc.__v } : {}),
  });
  const { run: act } = useDocMutation((fn, ...args) => fn(...args), { entity: qk.inventory.stockTransfer, id, invalidate: "stockTransfer" });

  const save = async (thenPost = false) => {
    if (busyRef.current) return;
    const body = payload();
    if (!body.items.length) { showError("Nothing to move", "Add at least one lot with a quantity"); return; }
    busyRef.current = true;
    setSaving(true);
    try {
      const draftId = id || createdRef.current?._id;
      let res;
      if (draftId) {
        res = await act(stockTransferService.update, draftId, { ...body, ...(!id && createdRef.current?.__v !== undefined ? { __v: createdRef.current.__v } : {}) });
      } else {
        res = await act(stockTransferService.create, { ...body, clientRequestId: requestIdRef.current });
        requestIdRef.current = newRequestId();
      }
      const saved = res?.data?.data || res?.data;
      if (!id && saved?._id) createdRef.current = saved;
      if (thenPost) {
        await act(stockTransferService.submit, saved._id);
        showSuccess("Posted", `${saved.transferNumber} moved the stock`);
      } else {
        showSuccess("Saved", saved.transferNumber);
      }
      navigate("/admin/inventory/stock-transfer");
    } catch (e) {
      showError("Could not save", getErrorMessage(e, "Save failed"));
    } finally {
      busyRef.current = false;
      setSaving(false);
    }
  };
  const post = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setSaving(true);
    try { await act(stockTransferService.submit, id); showSuccess("Posted", doc.transferNumber); navigate("/admin/inventory/stock-transfer"); } catch (e) { showError("Could not post", getErrorMessage(e, "Post failed")); } finally { busyRef.current = false; setSaving(false); }
  };
  const cancel = async (reason) => {
    await act(stockTransferService.cancel, id, { reason });
    showSuccess("Cancelled", doc.transferNumber);
    setCancelOpen(false);
    navigate("/admin/inventory/stock-transfer");
  };

  return (
    <Box p={4}>
      <Flex justify="space-between" align="center" mb={3} wrap="wrap" gap={2}>
        <HStack>
          <Text fontSize="lg" fontWeight="semibold">{doc ? doc.transferNumber : "New Stock Transfer"}</Text>
          {doc && <Badge colorScheme={doc.transferStatus === "submitted" ? "green" : doc.transferStatus === "cancelled" ? "red" : "gray"}>{doc.transferStatus === "submitted" ? "Posted" : doc.transferStatus}</Badge>}
        </HStack>
        <HStack>
          {editable && <Button size="sm" variant="outline" onClick={() => save(false)} isLoading={saving}>Save draft</Button>}
          {editable && hasPermission("stockTransfer_post") && <Button size="sm" colorScheme="green" onClick={() => (id ? post() : save(true))} isLoading={saving}>Post</Button>}
          {doc && doc.transferStatus !== "cancelled" && !viewOnly && hasPermission("stockTransfer_post") && <Button size="sm" variant="outline" colorScheme="red" onClick={() => setCancelOpen(true)}>Cancel</Button>}
        </HStack>
      </Flex>
      <Flex gap={4} wrap="wrap" mb={4}>
        <FormControl maxW="300px"><CustomFormLabel>Purpose</CustomFormLabel>
          <Select size="sm" value={form.purpose} isDisabled={!editable} onChange={(e) => setForm((f) => ({ ...f, purpose: e.target.value, toLocation: e.target.value === "scrap" ? "" : f.toLocation }))}>
            {PURPOSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </Select>
        </FormControl>
        <FormControl maxW="300px"><CustomFormLabel>From bin</CustomFormLabel>
          <Select size="sm" value={form.fromLocation} isDisabled={!editable} placeholder="Any bin" onChange={(e) => setForm((f) => ({ ...f, fromLocation: e.target.value, items: [] }))}>
            {bins.map((b) => <option key={b._id} value={b._id}>{b.fullName || b.locationCode}{b.locationType && b.locationType !== "warehouse" ? ` (${b.locationType})` : ""}</option>)}
          </Select>
        </FormControl>
        {!isScrap && (
          <FormControl maxW="300px"><CustomFormLabel>To bin</CustomFormLabel>
            <Select size="sm" value={form.toLocation} isDisabled={!editable} placeholder="Choose the destination" onChange={(e) => setForm((f) => ({ ...f, toLocation: e.target.value }))}>
              {destinationBins.map((b) => <option key={b._id} value={b._id}>{b.fullName || b.locationCode}</option>)}
            </Select>
          </FormControl>
        )}
        {/* The transfer posts on this date: an earlier day is checked against the stock the bin had then (and after) */}
        <FormControl maxW="180px" title="Posted on this date. An earlier date is checked against the stock on that date and every day after."><CustomFormLabel>Date</CustomFormLabel><Input size="sm" type="date" value={form.transferDate} max={getTodayForInput()} isReadOnly={!editable} onChange={(e) => setForm((f) => ({ ...f, transferDate: e.target.value }))} /></FormControl>
      </Flex>
      <Table size="sm" variant="simple">
        <Thead><Tr><Th>Lot (item · bin · batch)</Th><Th isNumeric>Available</Th><Th isNumeric>Quantity</Th>{editable && <Th />}</Tr></Thead>
        <Tbody>
          {form.items.map((l, i) => (
            <Tr key={i}>
              <Td>
                {editable ? (
                  <Select size="sm" value={l.inventoryStock} placeholder={stock.isLoading ? "Loading…" : "Choose a lot"} onChange={(e) => pickLot(i, e.target.value)}>
                    {lots.map((s) => <option key={s._id} value={s._id}>{s.itemName} · {s.locationName || "no bin"}{s.batchNumber ? ` · ${s.batchNumber}` : ""} · {s.quantity} {s.unit}</option>)}
                  </Select>
                ) : <Text fontSize="sm">{l.itemName}{l.batchNumber ? ` · ${l.batchNumber}` : ""}</Text>}
              </Td>
              <Td isNumeric>{l.available ?? "—"}</Td>
              <Td isNumeric><Input size="sm" type="number" min="0" step="any" textAlign="right" value={l.quantity} isReadOnly={!editable} onChange={(e) => setLine(i, { quantity: e.target.value })} w="120px" /> <Text as="span" fontSize="xs">{l.unit || ""}</Text></Td>
              {editable && <Td><IconButton size="xs" variant="ghost" colorScheme="red" icon={<FiTrash2 />} aria-label="Remove" onClick={() => setForm((f) => ({ ...f, items: f.items.filter((_, k) => k !== i) }))} /></Td>}
            </Tr>
          ))}
          {form.items.length === 0 && <Tr><Td colSpan={4}><Text fontSize="sm" color="fg.subtle">No lots yet.</Text></Td></Tr>}
        </Tbody>
      </Table>
      {editable && <Button size="xs" mt={2} variant="outline" leftIcon={<FiPlus />} onClick={addLine}>Add a lot</Button>}
      <FormControl mt={4} maxW="640px"><CustomFormLabel>Reason / remarks</CustomFormLabel><Textarea size="sm" rows={2} value={form.reason} isReadOnly={!editable} onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))} /></FormControl>
      <ReasonDialog isOpen={cancelOpen} title={`Cancel ${doc?.transferNumber}?`} prompt={doc?.transferStatus === "submitted" ? "The stock goes back where it came from (refused if it was used already)." : "The draft is cancelled."} confirmLabel="Cancel transfer" onConfirm={cancel} onClose={() => setCancelOpen(false)} />
    </Box>
  );
}
