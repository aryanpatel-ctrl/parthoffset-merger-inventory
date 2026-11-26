/**
 * Supplier Terms (F5): item terms per supplier — MOQ, pack size, lead time (#14) — and rate contracts (#27).
 * PO lines are checked against the terms; a line can draw on an active contract and takes its rate.
 */
import { useState } from "react";
import { getTodayForInput } from "../../../utils/dateHelpers";
import { useQuery } from "@tanstack/react-query";
import { Badge, Box, Button, Checkbox, Flex, FormControl, HStack, IconButton, Input, Select, Tab, Table, TabList, TabPanel, TabPanels, Tabs, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { FiPlus, FiTrash2 } from "react-icons/fi";
import { supplierTermsService } from "../../../api/services/inventoryModule.service";
import { supplierService } from "../../../api/services";
import { useDocMutation, getErrorMessage } from "../../../api/query";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import { ReasonDialog } from "../components";
import useInventoryEnums from "../hooks/useInventoryEnums";
import apiClient from "../../../api/client";
import { defaultGst } from "../utils/gstEngine";

const fmt = (d) => (d ? new Date(d).toLocaleDateString("en-IN") : "—");
// Owner 2026-11-21: the item from the item master and its unit from that item's own units (never typed, never "Kg")
const blankTerm = { supplier: "", itemType: "paper", itemName: "", uom: "", moq: "", packSize: "", leadTimeDays: "", supplierItemCode: "" };
const TERM_STATES = { in_force: ["In force", "green"], waiting: ["Starts later", "blue"], ended: ["Ended", "gray"], removed: ["Removed", "red"] };
// A new line: its GST % at the company's default (purchasing.default_gst_percent; owner 2026-11-22: was a typed 18)
const blankLine = { itemType: "paper", itemName: "", unit: "", rate: "", gstPercent: "", maxQty: "" };

/** The item master's active items of a type, each with its units (GET /inventory/supplier-terms/item-options) */
function useItemOptions(itemType) {
  return useQuery({
    queryKey: ["inventory", "supplierTerms", "itemOptions", itemType],
    queryFn: async ({ signal }) => {
      const res = await apiClient.get(`/inventory/supplier-terms/item-options?itemType=${encodeURIComponent(itemType || "")}`, { signal });
      return Array.isArray(res?.data) ? res.data : [];
    },
    enabled: !!itemType,
  });
}

/** Type, item and unit chosen from the masters: the item from its type's items, the unit from that item's units */
function ItemChoice({ itemType, itemName, unit, onChange, size = "sm" }) {
  const { options } = useInventoryEnums();
  const list = useItemOptions(itemType).data || [];
  const item = list.find((x) => x.name === itemName);
  const units = item?.units || (unit ? [unit] : []);
  return (
    <>
      <Select size={size} aria-label="Type" value={itemType} onChange={(e) => onChange({ itemType: e.target.value, itemName: "", unit: "" })}>
        {options("itemTypes").map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
      </Select>
      <Select size={size} aria-label="Item" placeholder="Choose the item" value={itemName} onChange={(e) => {
        const chosen = list.find((x) => x.name === e.target.value);
        onChange({ itemName: e.target.value, unit: chosen?.units?.[0] || "" });
      }}>
        {list.map((x) => <option key={x._id} value={x.name}>{x.name}</option>)}
        {itemName && !item && <option value={itemName}>{itemName}</option>}
      </Select>
      <Select size={size} aria-label="Unit" value={unit} onChange={(e) => onChange({ unit: e.target.value })}>
        {units.map((u) => <option key={u} value={u}>{u}</option>)}
      </Select>
    </>
  );
}

export default function SupplierTerms() {
  const { hasPermission } = usePermission();
  const { showSuccess, showError } = useCustomToast();
  const canManage = hasPermission("supplierTerms_manage");
  const canApprove = hasPermission("supplierTerms_approve");
  const [term, setTerm] = useState(null);
  const [contract, setContract] = useState(null);
  const { gstOptions } = useInventoryEnums();
  const [closing, setClosing] = useState(null);

  const suppliers = useQuery({ queryKey: ["dropdown", "suppliers-terms"], queryFn: async ({ signal }) => (await supplierService.getAll?.({ limit: 500 }, { signal }))?.data ?? [] });
  const supplierList = (() => { const l = suppliers.data?.data || suppliers.data || []; return Array.isArray(l) ? l : []; })();
  const [history, setHistory] = useState(false);
  const items = useQuery({ queryKey: ["inventory", "supplierTerms", "items", history], queryFn: async ({ signal }) => (await supplierTermsService.listItems(history ? { history: 1 } : {}, { signal }))?.data ?? [] });
  const contracts = useQuery({ queryKey: ["inventory", "supplierTerms", "contracts", "all"], queryFn: async ({ signal }) => (await supplierTermsService.listContracts({}, { signal }))?.data ?? [] });
  const { run } = useDocMutation((fn, ...args) => fn(...args), { invalidate: "supplierTerms" });
  const refresh = () => { items.refetch(); contracts.refetch(); };
  const attempt = async (fn, msg) => { try { await fn(); showSuccess("Saved", msg); refresh(); return true; } catch (e) { showError("Could not save", getErrorMessage(e, "Save failed")); return false; } };

  const saveTerm = () => attempt(async () => {
    const { _id, supplier, ...rest } = term;
    await run(supplierTermsService.saveItem, { supplier: supplier?._id || supplier, ...rest, moq: Number(rest.moq) || 0, packSize: Number(rest.packSize) || 0, leadTimeDays: rest.leadTimeDays === "" ? null : Number(rest.leadTimeDays) }, _id);
    setTerm(null);
  }, term?.itemName);
  const saveContract = () => attempt(async () => {
    // Number and status are the server's: left out of what is sent
    const { _id, supplier, contractNumber: _number, contractStatus: _status, ...rest } = contract;
    await run(supplierTermsService.saveContract, {
      supplier: supplier?._id || supplier, supplierRef: rest.supplierRef || null, validFrom: new Date(rest.validFrom).toISOString(), validTo: new Date(rest.validTo).toISOString(), remarks: rest.remarks || null,
      items: rest.items.map((l) => ({ ...(l._id ? { _id: l._id } : {}), itemType: l.itemType, itemName: l.itemName, unit: l.unit, rate: Number(l.rate) || 0, gstPercent: Number(l.gstPercent) || 0, maxQty: Number(l.maxQty) || 0 })),
    }, _id);
    setContract(null);
  }, contract?.contractNumber || "Rate contract");

  return (
    <Box p={4}>
      <Text fontSize="lg" fontWeight="semibold" mb={1}>Supplier Terms</Text>
      <Text fontSize="xs" color="fg.subtle" mb={3}>Minimum order and pack size per supplier and item are checked on every PO; an active rate contract fixes the rate a PO line takes.</Text>
      <Tabs size="sm" variant="enclosed">
        <TabList><Tab>Item terms</Tab><Tab>Rate contracts</Tab></TabList>
        <TabPanels>
          <TabPanel px={0}>
            <HStack mb={2} spacing={4}>
              {canManage && <Button size="xs" leftIcon={<FiPlus />} onClick={() => setTerm({ ...blankTerm, effectiveFrom: getTodayForInput() })}>Add terms</Button>}
              <Checkbox size="sm" isChecked={history} onChange={(e) => setHistory(e.target.checked)}>Show history</Checkbox>
            </HStack>
            {term && (
              <Box borderWidth="1px" borderRadius="md" p={3} mb={3}>
                <Flex gap={3} wrap="wrap">
                  <FormControl maxW="220px"><CustomFormLabel>Supplier</CustomFormLabel><Select size="sm" value={term.supplier?._id || term.supplier} placeholder="Choose" onChange={(e) => setTerm((t) => ({ ...t, supplier: e.target.value }))}>{supplierList.map((s) => <option key={s._id} value={s._id}>{s.supplierName}</option>)}</Select></FormControl>
                  <FormControl maxW="460px"><CustomFormLabel>Type · Item · Unit</CustomFormLabel><HStack spacing={2}>
                    <ItemChoice itemType={term.itemType} itemName={term.itemName} unit={term.uom}
                      onChange={(p) => setTerm((t) => ({ ...t, ...(p.itemType !== undefined ? { itemType: p.itemType } : {}), ...(p.itemName !== undefined ? { itemName: p.itemName } : {}), ...(p.unit !== undefined ? { uom: p.unit } : {}) }))} />
                  </HStack></FormControl>
                  <FormControl maxW="100px"><CustomFormLabel>MOQ</CustomFormLabel><Input size="sm" type="number" value={term.moq} onChange={(e) => setTerm((t) => ({ ...t, moq: e.target.value }))} /></FormControl>
                  <FormControl maxW="100px"><CustomFormLabel>Pack size</CustomFormLabel><Input size="sm" type="number" value={term.packSize} onChange={(e) => setTerm((t) => ({ ...t, packSize: e.target.value }))} /></FormControl>
                  <FormControl maxW="110px"><CustomFormLabel>Lead time (days)</CustomFormLabel><Input size="sm" type="number" value={term.leadTimeDays ?? ""} onChange={(e) => setTerm((t) => ({ ...t, leadTimeDays: e.target.value }))} /></FormControl>
                  <FormControl maxW="160px"><CustomFormLabel>Start date</CustomFormLabel><Input size="sm" type="date" aria-label="Start date" min={getTodayForInput()} value={term.effectiveFrom || ""} onChange={(e) => setTerm((t) => ({ ...t, effectiveFrom: e.target.value }))} /></FormControl>
                </Flex>
                <HStack mt={2}><Button size="xs" colorScheme="green" onClick={saveTerm}>Save</Button><Button size="xs" variant="outline" onClick={() => setTerm(null)}>Cancel</Button></HStack>
              </Box>
            )}
            <Table size="sm"><Thead><Tr><Th>Supplier</Th><Th>Item</Th><Th isNumeric>MOQ</Th><Th isNumeric>Pack</Th><Th isNumeric>Lead time</Th><Th>From</Th><Th>To</Th><Th>State</Th><Th /></Tr></Thead>
              <Tbody>
                {(items.data || []).map((t) => (
                  <Tr key={t._id}>
                    <Td>{t.supplier?.supplierName || "—"}</Td><Td>{t.itemName} <Text as="span" fontSize="xs" color="fg.subtle">({t.itemType})</Text></Td>
                    <Td isNumeric>{t.moq ? `${t.moq} ${t.uom}` : "—"}</Td><Td isNumeric>{t.packSize ? `${t.packSize} ${t.uom}` : "—"}</Td><Td isNumeric>{t.leadTimeDays != null ? `${t.leadTimeDays} d` : "—"}</Td>
                    <Td>{t.effectiveFrom}</Td><Td>{t.effectiveTo || "—"}</Td><Td><Badge colorScheme={TERM_STATES[t.state]?.[1] || "gray"}>{TERM_STATES[t.state]?.[0] || t.state}</Badge></Td>
                    <Td textAlign="right">{canManage && (t.state === "in_force" || t.state === "waiting") && <HStack justify="flex-end"><Button size="xs" variant="outline" onClick={() => setTerm({ ...t, effectiveFrom: getTodayForInput() })}>Edit</Button><IconButton size="xs" variant="ghost" colorScheme="red" icon={<FiTrash2 />} aria-label="Delete" onClick={() => attempt(() => run(supplierTermsService.deleteItem, t._id), "Deleted")} /></HStack>}</Td>
                  </Tr>
                ))}
                {!(items.data || []).length && <Tr><Td colSpan={9}><Text fontSize="sm" color="fg.subtle">No item terms yet.</Text></Td></Tr>}
              </Tbody>
            </Table>
          </TabPanel>
          <TabPanel px={0}>
            {canManage && <Button size="xs" leftIcon={<FiPlus />} mb={2} onClick={() => setContract({ supplier: "", supplierRef: "", validFrom: getTodayForInput(), validTo: "", items: [{ ...blankLine, gstPercent: defaultGst() }] })}>New rate contract</Button>}
            {contract && (
              <Box borderWidth="1px" borderRadius="md" p={3} mb={3}>
                <Flex gap={3} wrap="wrap">
                  <FormControl maxW="240px"><CustomFormLabel>Supplier</CustomFormLabel><Select size="sm" value={contract.supplier?._id || contract.supplier} placeholder="Choose" onChange={(e) => setContract((c) => ({ ...c, supplier: e.target.value }))}>{supplierList.map((s) => <option key={s._id} value={s._id}>{s.supplierName}</option>)}</Select></FormControl>
                  <FormControl maxW="160px"><CustomFormLabel>Valid from</CustomFormLabel><Input size="sm" type="date" value={String(contract.validFrom).slice(0, 10)} onChange={(e) => setContract((c) => ({ ...c, validFrom: e.target.value }))} /></FormControl>
                  <FormControl maxW="160px"><CustomFormLabel>Valid to</CustomFormLabel><Input size="sm" type="date" value={String(contract.validTo || "").slice(0, 10)} onChange={(e) => setContract((c) => ({ ...c, validTo: e.target.value }))} /></FormControl>
                  <FormControl maxW="200px"><CustomFormLabel>Supplier ref.</CustomFormLabel><Input size="sm" value={contract.supplierRef || ""} onChange={(e) => setContract((c) => ({ ...c, supplierRef: e.target.value }))} /></FormControl>
                </Flex>
                <Table size="sm" mt={2}><Thead><Tr><Th>Type</Th><Th>Item</Th><Th>Unit</Th><Th isNumeric>Rate</Th><Th isNumeric>GST %</Th><Th isNumeric>Max qty</Th><Th /></Tr></Thead>
                  <Tbody>{contract.items.map((l, i) => {
                    const set = (patch) => setContract((c) => ({ ...c, items: c.items.map((x, k) => (k === i ? { ...x, ...patch } : x)) }));
                    return (
                      <Tr key={i}>
                        <Td colSpan={3}><HStack spacing={1}><ItemChoice size="xs" itemType={l.itemType} itemName={l.itemName} unit={l.unit} onChange={(p) => set(p)} /></HStack></Td>
                        <Td isNumeric><Input size="xs" w="80px" type="number" value={l.rate} onChange={(e) => set({ rate: e.target.value })} /></Td>
                        <Td isNumeric><Select size="xs" w="80px" value={l.gstPercent} onChange={(e) => set({ gstPercent: e.target.value })}>{gstOptions(l.gstPercent).map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</Select></Td>
                        <Td isNumeric><Input size="xs" w="90px" type="number" placeholder="no limit" value={l.maxQty || ""} onChange={(e) => set({ maxQty: e.target.value })} /></Td>
                        <Td><IconButton size="xs" variant="ghost" colorScheme="red" icon={<FiTrash2 />} aria-label="Remove" onClick={() => setContract((c) => ({ ...c, items: c.items.filter((_, k) => k !== i) }))} /></Td>
                      </Tr>
                    );
                  })}</Tbody>
                </Table>
                <HStack mt={2}><Button size="xs" variant="outline" leftIcon={<FiPlus />} onClick={() => setContract((c) => ({ ...c, items: [...c.items, { ...blankLine, gstPercent: defaultGst() }] }))}>Add item</Button><Button size="xs" colorScheme="green" onClick={saveContract}>Save draft</Button><Button size="xs" variant="outline" onClick={() => setContract(null)}>Cancel</Button></HStack>
              </Box>
            )}
            <Table size="sm"><Thead><Tr><Th>Contract</Th><Th>Supplier</Th><Th>Validity</Th><Th>Items (released / max)</Th><Th>Status</Th><Th /></Tr></Thead>
              <Tbody>
                {(contracts.data || []).map((c) => (
                  <Tr key={c._id}>
                    <Td>{c.contractNumber}</Td><Td>{c.supplier?.supplierName}</Td><Td>{fmt(c.validFrom)} – {fmt(c.validTo)}</Td>
                    <Td>{(c.items || []).map((l) => <Text key={l._id} fontSize="xs">{l.itemName} ₹{l.rate}/{l.unit} · {l.releasedQty}{l.maxQty ? ` / ${l.maxQty}` : ""}</Text>)}</Td>
                    <Td><Badge colorScheme={c.contractStatus === "active" ? "green" : c.contractStatus === "draft" ? "gray" : "red"}>{c.contractStatus}</Badge></Td>
                    <Td textAlign="right"><HStack justify="flex-end">
                      {c.contractStatus === "draft" && canManage && <Button size="xs" variant="outline" onClick={() => setContract({ ...c })}>Edit</Button>}
                      {c.contractStatus === "draft" && canApprove && <Button size="xs" colorScheme="green" onClick={() => attempt(() => run(supplierTermsService.activateContract, c._id), `${c.contractNumber} active`)}>Activate</Button>}
                      {["draft", "active"].includes(c.contractStatus) && canApprove && <Button size="xs" variant="outline" colorScheme="red" onClick={() => setClosing(c)}>Close</Button>}
                    </HStack></Td>
                  </Tr>
                ))}
                {!(contracts.data || []).length && <Tr><Td colSpan={6}><Text fontSize="sm" color="fg.subtle">No rate contracts yet.</Text></Td></Tr>}
              </Tbody>
            </Table>
          </TabPanel>
        </TabPanels>
      </Tabs>
      <ReasonDialog isOpen={!!closing} title={`Close ${closing?.contractNumber}?`} prompt="No more PO lines can draw on it." confirmLabel="Close contract" onConfirm={async (reason) => { await run(supplierTermsService.closeContract, closing._id, { reason }); setClosing(null); refresh(); }} onClose={() => setClosing(null)} />
    </Box>
  );
}
