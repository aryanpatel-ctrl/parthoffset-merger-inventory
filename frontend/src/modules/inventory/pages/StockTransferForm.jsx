/**
 * Stock Transfer form (#58): choose the purpose, the bins and the lots to move; Post moves the stock (ledger pair
 * per line); a posted transfer is cancelled by reversal. Send to vendor (owner 2026-12-26): our blanks out of the store
 * to a tooling vendor, on a printed challan, into the count Process Approval › Stock at vendors keeps. Send (owner
 * 2027-01-01): the goods leave now and are in transit; the other place confirms what arrived, as often as some arrives, and
 * what never comes is settled: found here, or lost. A pallet's label scanned adds its lot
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
import { Act, Scan, findPallets } from "../pallets/parts";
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
  const [missing, setMissing] = useState(null); // "found" / "lost": what still has not come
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
      items: (d.items || []).map((l) => ({ inventoryStock: l.inventoryStock?._id || l.inventoryStock, itemName: l.itemName, batchNumber: l.batchNumber, unit: l.unit, quantity: d.onWay ? l.onWay : l.quantity, sent: l.quantity, received: l.received || 0, returned: l.returned || 0, lost: l.lost || 0, left: l.onWay || 0, available: null })),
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

  const onWay = !!doc?.onWay;
  const editable = !viewOnly && (!doc || doc.transferStatus === "draft") && !onWay;
  const mayPost = hasPermission("stockTransfer_post");
  const receiving = onWay && !viewOnly && mayPost;
  const isScrap = form.purpose === "scrap";
  const toVendor = form.purpose === "send_to_vendor";
  const vendors = useToolVendors(doc?.toVendor, toVendor);
  // Never into a quarantine / scrap / at-vendor / in-transit bin: goods go there only through their own document
  // (QC rejection, scrap, job work); the server refuses it (stockTransfer.service)
  const destinationBins = bins.filter((b) => !HELD.includes(b.locationType));
  // To another plant (owner 2027-01-01): never posted at once; sent here, confirmed there
  const manyPlants = new Set(bins.map((b) => b.plant)).size > 1;
  const plantOf = (binId) => bins.find((b) => String(b._id) === String(binId))?.plant;
  const firstLot = lots.find((s) => String(s._id) === String(form.items.find((l) => l.inventoryStock)?.inventoryStock));
  const fromPlant = plantOf(form.fromLocation || firstLot?.location?._id || firstLot?.location);
  const otherPlant = !!doc?.otherPlant || (form.purpose === "transfer" && !!fromPlant && !!form.toLocation && plantOf(form.toLocation) !== fromPlant);
  const binName = (b) => `${b.fullName || b.locationCode}${manyPlants && b.warehouse ? `, ${b.warehouse}` : ""}`;

  const setLine = (i, patch) => setForm((f) => ({ ...f, items: f.items.map((l, k) => (k === i ? { ...l, ...patch } : l)) }));
  const addLine = () => setForm((f) => ({ ...f, items: [...f.items, { inventoryStock: "", quantity: "" }] }));
  const pickLot = (i, stockId) => {
    const lot = lots.find((s) => String(s._id) === String(stockId));
    setLine(i, { inventoryStock: stockId, itemName: lot?.itemName, batchNumber: lot?.batchNumber, unit: lot?.unit, available: lot ? (lot.quantity || 0) - (lot.reservedQty || 0) : null, quantity: lot ? (lot.quantity || 0) - (lot.reservedQty || 0) : "" });
  };

  // A pallet scanned: its lot is added with all that is free of it
  const lotOfPallet = (p) => lots.find((s) => String(s._id) === String(p.stockId));
  const scanPallet = async (code) => {
    let found;
    try { found = await findPallets(code); } catch (e) { showError("Not found", getErrorMessage(e, "The pallet could not be read")); return; }
    const here = found.filter(lotOfPallet);
    if (!found.length) { showError("Not found", `${code} is not in stock`); return; }
    if (!here.length) { showError("Not in this bin", `${found[0].batch || code} is in ${found[0].place}`); return; }
    const fresh = here.filter((p) => !form.items.some((l) => String(l.inventoryStock) === String(lotOfPallet(p)._id)));
    if (!fresh.length) { showError("Scanned already", here[0].batch || code); return; }
    if (fresh.length > 1) return fresh;
    takePallet(fresh[0]);
  };
  const takePallet = (pallet) => {
    const lot = lotOfPallet(pallet);
    const free = (lot.quantity || 0) - (lot.reservedQty || 0);
    setForm((f) => ({ ...f, items: [...f.items.filter((l) => l.inventoryStock), { inventoryStock: lot._id, itemName: lot.itemName, batchNumber: lot.batchNumber, unit: lot.unit, available: free, quantity: free }] }));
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
  const save = async (then = null) => {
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
      if (then === "send") {
        await act(stockTransferService.send, saved._id);
        showSuccess("Sent", `${saved.transferNumber} is on its way: it is confirmed when it arrives`);
      } else if (then === "post") {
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
  // Sent, and confirmed there: what was sent, what came, what did not
  const moved = onWay || form.items.some((l) => l.returned > 0 || l.lost > 0) || (doc?.transferStatus === "submitted" && !!doc?.sentAt);
  const settled = form.items.some((l) => l.returned > 0 || l.lost > 0);
  const wrong = onWay && form.items.some((l) => l.quantity === "" || !(Number(l.quantity) >= 0) || Number(l.quantity) > Number(l.left));
  const nothing = !wrong && form.items.every((l) => !(Number(l.quantity) > 0));
  const confirmReceived = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    try {
      const res = await act(stockTransferService.receive, id, { items: form.items.map((l, itemIndex) => ({ itemIndex, quantity: Number(l.quantity) })) });
      const now = res?.data?.data || res?.data;
      if (now?.onWay) showSuccess("Received", `The rest of ${doc.transferNumber} is still on the way`);
      else {
        showSuccess("Received", `${doc.transferNumber} is received`);
        navigate("/admin/inventory/stock-transfer");
      }
    } catch (e) {
      showError("Not received", getErrorMessage(e, "Could not confirm"));
    } finally {
      busyRef.current = false;
    }
  };
  const settle = async (reason) => {
    await act(stockTransferService.settle, id, { as: missing, reason });
    showSuccess(missing === "found" ? "Back in stock" : "Written off", `${doc.transferNumber} is closed`);
    setMissing(null);
    navigate("/admin/inventory/stock-transfer");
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
          {doc && <Badge colorScheme={doc.transferStatus === "submitted" ? "green" : doc.transferStatus === "cancelled" ? "red" : onWay ? "orange" : "gray"}>{doc.transferStatus === "submitted" ? "Posted" : onWay ? (doc.partReceived ? "Part received" : "On the way") : doc.transferStatus}</Badge>}
        </HStack>
        <HStack>
          {doc?.toVendor && <PrintButton template="vendorChallan" data={doc} label="Print challan" />}
          {editable && <Button size="sm" variant="outline" onClick={() => save()} isLoading={saving}>Save draft</Button>}
          {editable && mayPost && ["putaway", "transfer"].includes(form.purpose) && <Button size="sm" variant="outline" onClick={() => save("send")} isLoading={saving} isDisabled={!form.toLocation} title={form.toLocation ? "It leaves now; the other place confirms what arrives" : "Choose the To bin first"} data-testid="transfer-send">Send</Button>}
          {receiving && <Act onClick={confirmReceived} why={wrong ? "Enter what arrived, not more than is on the way" : nothing ? "Enter what arrived" : ""} testId="transfer-received">Confirm received</Act>}
          {receiving && <Act plain onClick={() => setMissing("found")} testId="transfer-found">Found here</Act>}
          {receiving && <Act plain onClick={() => setMissing("lost")} why={hasPermission("stockAdjustment_approve") ? "" : "Only who approves stock corrections writes stock off"} testId="transfer-lost">Lost</Act>}
          {editable && mayPost && <Button size="sm" colorScheme="green" onClick={() => save("post")} isLoading={saving} isDisabled={otherPlant} title={otherPlant ? "Another plant: Send it, they confirm what arrives" : undefined}>{toVendor ? "Send to vendor" : "Post"}</Button>}
          {doc && doc.transferStatus !== "cancelled" && !viewOnly && mayPost && <Button size="sm" variant="outline" colorScheme="red" isDisabled={onWay && doc.partReceived} title={onWay && doc.partReceived ? "Part of it arrived: settle the rest with Found here or Lost" : undefined} onClick={() => setCancelOpen(true)}>Cancel</Button>}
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
            {bins.map((b) => <option key={b._id} value={b._id}>{binName(b)}{b.locationType && b.locationType !== "warehouse" ? ` (${b.locationType})` : ""}</option>)}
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
              {destinationBins.map((b) => <option key={b._id} value={b._id}>{binName(b)}</option>)}
            </Select>
          </FormControl>
        )}
        {/* The transfer posts on this date: an earlier day is checked against the stock the bin had then (and after) */}
        <FormControl maxW="180px" title="Posted on this date. An earlier date is checked against the stock on that date and every day after."><CustomFormLabel>Date</CustomFormLabel><Input size="sm" type="date" value={form.transferDate} max={getTodayForInput()} isReadOnly={!editable} onChange={(e) => setForm((f) => ({ ...f, transferDate: e.target.value }))} /></FormControl>
      </Flex>
      {editable && <Box mb={2}><Scan label="Scan a pallet" onScan={scanPallet} onPick={takePallet} testId="transfer-scan" /></Box>}
      <Table size="sm" variant="simple">
        <Thead><Tr><Th>Lot (item · bin · batch)</Th>{moved ? <><Th isNumeric>Sent</Th><Th isNumeric>Received</Th>{settled && <><Th isNumeric>Found</Th><Th isNumeric>Lost</Th></>}</> : <Th isNumeric>Available</Th>}{(!moved || onWay) && <Th isNumeric>{onWay ? "Arrived now" : "Quantity"}</Th>}{editable && <Th />}</Tr></Thead>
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
              {moved ? <><Td isNumeric>{l.sent}</Td><Td isNumeric>{l.received}</Td>{settled && <><Td isNumeric>{l.returned}</Td><Td isNumeric>{l.lost}</Td></>}</> : <Td isNumeric>{l.available ?? "—"}</Td>}
              {(!moved || onWay) && <Td isNumeric><Input size="sm" type="number" min="0" step="any" textAlign="right" value={l.quantity} isReadOnly={!editable && !receiving} aria-label={`${onWay ? "Arrived" : "Quantity"} ${l.batchNumber || l.itemName || i + 1}`} onChange={(e) => setLine(i, { quantity: e.target.value })} w="120px" /> <Text as="span" fontSize="xs">{l.unit || ""}</Text></Td>}
              {editable && <Td><IconButton size="xs" variant="ghost" colorScheme="red" icon={<FiTrash2 />} aria-label="Remove" onClick={() => setForm((f) => ({ ...f, items: f.items.filter((_, k) => k !== i) }))} /></Td>}
            </Tr>
          ))}
          {form.items.length === 0 && <Tr><Td colSpan={6}><Text fontSize="sm" color="fg.subtle">No lots yet.</Text></Td></Tr>}
        </Tbody>
      </Table>
      {editable && <Button size="xs" mt={2} variant="outline" leftIcon={<FiPlus />} onClick={addLine}>Add a lot</Button>}
      <FormControl mt={4} maxW="640px"><CustomFormLabel>Reason / remarks</CustomFormLabel><Textarea size="sm" rows={2} value={form.reason} isReadOnly={!editable} onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))} /></FormControl>
      <ReasonDialog isOpen={cancelOpen} title={`Cancel ${doc?.transferNumber}?`} prompt={doc?.transferStatus === "submitted" ? "The stock goes back where it came from (refused if it was used already)." : onWay ? "The stock goes back where it came from." : "The draft is cancelled."} confirmLabel="Cancel transfer" onConfirm={cancel} onClose={() => setCancelOpen(false)} />
      <ReasonDialog isOpen={!!missing} title={missing === "lost" ? "Lost on the way?" : "Found here?"} prompt={`${form.items.filter((l) => l.left > 0).map((l) => `${l.left} ${l.unit || ""} ${l.batchNumber || l.itemName}`).join(", ")} ${missing === "lost" ? "did not arrive and is written off." : "never left: it is back in the stock it came from."}`} confirmLabel={missing === "lost" ? "Write off" : "Put back"} onConfirm={settle} onClose={() => setMissing(null)} />
    </Box>
  );
}
