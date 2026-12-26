/**
 * Stock Transfer form (#58): choose the purpose, the bins and the lots to move; Post moves the stock (ledger pair
 * per line); a posted transfer is cancelled by reversal. Send to vendor (owner 2026-12-26): our blanks out of the store
 * to a tooling vendor, on a printed challan, into the count Process Approval › Stock at vendors keeps
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useLocation, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Badge, Box, Button, Flex, FormControl, HStack, IconButton, Input, Select, Table, Tbody, Td, Text, Textarea, Th, Thead, Tr } from "@chakra-ui/react";
import { FiPlus, FiTrash2 } from "react-icons/fi";
import { qk, useDocMutation, getErrorMessage } from "../../../api/query";
import { stockTransferService, inventoryStockService, inventoryLocationService } from "../../../api/services/inventoryModule.service";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import { formatDateForInput, getTodayForInput } from "../../../utils/dateHelpers";
import PrintButton from "../../../shared/components/PrintButton";
import { useToolVendors, VENDOR_STOCK_KINDS } from "../../../shared/vendorStock";
import { ReasonDialog } from "../components";
import useInventoryEnums from "../hooks/useInventoryEnums";

const HELD = ["quarantine", "scrap", "at_vendor", "in_transit"];

export default function StockTransferForm({ id: idProp, isReadOnly = false }) {
  const params = useParams();
  const id = idProp || params.id;
  const navigate = useNavigate();
  const location = useLocation();
  const { hasPermission } = usePermission();
  const { showSuccess, showError } = useCustomToast();
  const { options } = useInventoryEnums();
  const viewOnly = isReadOnly || location.pathname.includes("/view/");

  // Opened from Stock at vendors: ?purpose=send_to_vendor&vendor=…&kind=…
  const [asked] = useSearchParams();
  const [form, setForm] = useState({ purpose: asked.get("purpose") || "putaway", fromLocation: "", toLocation: "", toVendor: asked.get("vendor") || "", vendorStockKind: asked.get("kind") || VENDOR_STOCK_KINDS[0][0], reason: "", transferDate: getTodayForInput(), items: [] });
  const [doc, setDoc] = useState(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  // Double submit guard: a synchronous lock (a second click in the same frame does not see `saving` yet), and the
  // draft a "save and post" already created (when its post failed, the next click updates that draft instead of
  // creating another)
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
      toVendor: d.toVendor?._id || "", vendorStockKind: d.vendorStockKind || VENDOR_STOCK_KINDS[0][0],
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
    return (Array.isArray(list) ? list : []).filter((s) => (s.quantity || 0) > 0 && (!form.fromLocation || String(s.location?._id || s.location || "") === String(form.fromLocation))
      // A vendor is sent usable stock only (the server refuses the rest)
      && (form.purpose !== "send_to_vendor" || (s.stockType === "unrestricted" && !s.held && !s.expired)));
  }, [stock.data, form.fromLocation, form.purpose]);

  const editable = !viewOnly && (!doc || doc.transferStatus === "draft");
  const isScrap = form.purpose === "scrap";
  const toVendor = form.purpose === "send_to_vendor";
  const vendors = useToolVendors(doc?.toVendor, toVendor);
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
    purpose: form.purpose, fromLocation: form.fromLocation || null, toLocation: isScrap || toVendor ? null : form.toLocation || null,
    toVendor: toVendor ? form.toVendor || null : null, vendorStockKind: toVendor ? form.vendorStockKind : null,
    reason: form.reason || null, transferDate: form.transferDate ? new Date(form.transferDate).toISOString() : undefined,
    items: form.items.filter((l) => l.inventoryStock && Number(l.quantity) > 0).map((l) => ({ inventoryStock: l.inventoryStock, quantity: Number(l.quantity) })),
    ...(doc?.__v !== undefined ? { __v: doc.__v } : {}),
  });
  const { run: act } = useDocMutation((fn, ...args) => fn(...args), { entity: qk.inventory.stockTransfer, id, invalidate: "stockTransfer" });

  const postedText = (t) => (t.toVendor ? `${t.transferNumber}: sent to ${t.toVendor.supplierName}` : `${t.transferNumber} moved the stock`);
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
        res = await act(stockTransferService.create, body);
      }
      const saved = res?.data?.data || res?.data;
      if (!id && saved?._id) createdRef.current = saved;
      if (thenPost) {
        await act(stockTransferService.submit, saved._id);
        showSuccess("Posted", postedText(saved));
      } else {
        showSuccess("Saved as draft", `${saved.transferNumber} is saved: Post it when the goods move`);
      }
      navigate("/admin/inventory/stock-transfer");
    } catch (e) {
      showError("Could not save", getErrorMessage(e, "Save failed"));
    } finally {
      busyRef.current = false;
      setSaving(false);
    }
  };
  const cancel = async (reason) => {
    await act(stockTransferService.cancel, id, { reason });
    showSuccess("Cancelled", doc.transferStatus === "draft" ? `${doc.transferNumber} was cancelled` : `${doc.transferNumber} was cancelled; the stock moved back`);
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
          {doc?.toVendor && <PrintButton template="vendorChallan" data={doc} label="Print challan" />}
          {editable && <Button size="sm" variant="outline" onClick={() => save(false)} isLoading={saving}>Save draft</Button>}
          {editable && hasPermission("stockTransfer_post") && <Button size="sm" colorScheme="green" onClick={() => save(true)} isLoading={saving}>{toVendor ? "Send to vendor" : "Post"}</Button>}
          {doc && doc.transferStatus !== "cancelled" && !viewOnly && hasPermission("stockTransfer_post") && <Button size="sm" variant="outline" colorScheme="red" onClick={() => setCancelOpen(true)}>Cancel</Button>}
        </HStack>
      </Flex>
      <Flex gap={4} wrap="wrap" mb={4}>
        <FormControl maxW="300px"><CustomFormLabel>Purpose</CustomFormLabel>
          <Select size="sm" value={form.purpose} isDisabled={!editable} onChange={(e) => setForm((f) => ({ ...f, purpose: e.target.value, toLocation: ["scrap", "send_to_vendor"].includes(e.target.value) ? "" : f.toLocation }))}>
            {/* The purposes the server takes, in its words (inventory enums), never typed here */}
            {options("transferPurposes").map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </Select>
        </FormControl>
        <FormControl maxW="300px"><CustomFormLabel>From bin</CustomFormLabel>
          <Select size="sm" value={form.fromLocation} isDisabled={!editable} placeholder="Any bin" onChange={(e) => setForm((f) => ({ ...f, fromLocation: e.target.value, items: [] }))}>
            {bins.map((b) => <option key={b._id} value={b._id}>{b.fullName || b.locationCode}{b.locationType && b.locationType !== "warehouse" ? ` (${b.locationType})` : ""}</option>)}
          </Select>
        </FormControl>
        {toVendor && (
          <>
            <FormControl maxW="300px"><CustomFormLabel>Vendor</CustomFormLabel>
              <Select size="sm" value={form.toVendor} isDisabled={!editable} placeholder="Choose the vendor" onChange={(e) => setForm((f) => ({ ...f, toVendor: e.target.value }))} data-testid="transfer-vendor">
                {vendors.map((v) => <option key={v._id} value={v._id}>{v.name}</option>)}
              </Select>
            </FormControl>
            <FormControl maxW="200px"><CustomFormLabel>Counts there as</CustomFormLabel>
              <Select size="sm" value={form.vendorStockKind} isDisabled={!editable} onChange={(e) => setForm((f) => ({ ...f, vendorStockKind: e.target.value }))} data-testid="transfer-vendor-kind">
                {VENDOR_STOCK_KINDS.map(([k, , label]) => <option key={k} value={k}>{label}</option>)}
              </Select>
            </FormControl>
          </>
        )}
        {!isScrap && !toVendor && (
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
