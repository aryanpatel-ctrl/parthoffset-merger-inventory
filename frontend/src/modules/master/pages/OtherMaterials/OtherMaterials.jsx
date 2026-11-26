import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Badge, Checkbox, FormControl, HStack, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay,
  SimpleGrid, Table, Tbody, Td, Text, Th, Thead, Tr, VStack,
} from "@chakra-ui/react";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import { CustomButton, CustomFormLabel, CustomSelect } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import useInventoryEnums from "../../../inventory/hooks/useInventoryEnums";

const PATH = "/inventory/other-items";
// The item types this screen keeps (paper and ink & chemical have their own screens); their words and the units are the
// server's (owner 2026-11-21: never typed here)
const OWN_TYPES = ["films", "packing", "other"];
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
const blank = () => ({ itemType: "films", name: "", stockUom: "Kg", buyUom: "", buyFactor: "", hsnCode: "", gstRate: "", stockSection: "store", shelfLifeDays: "" });
const formOf = (r) => ({
  id: r._id, code: r.code, itemType: r.itemType, name: r.name, stockUom: r.stockUom, buyUom: r.purchaseUoms?.[0]?.uom || "", buyFactor: r.purchaseUoms?.[0]?.factor ?? "",
  otherUoms: (r.purchaseUoms || []).slice(1), hsnCode: r.hsnCode || "", gstRate: r.gstRate ?? "", stockSection: r.stockSection, shelfLifeDays: r.shelfLifeDays ?? "",
});

/**
 * Film, packing and everything else bought that has no master of its own, such as blank CTP plates. Paper and Ink &
 * Chemical, which holds glue, keep their own screens. The stock unit is the one quantities and policies use; a purchase
 * unit says how much stock one Roll or Box holds.
 */
export default function OtherMaterials() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const { options: enumOptions, labelOf } = useInventoryEnums();
  const TYPES = OWN_TYPES.map((k) => [k, labelOf("itemTypes", k)]);
  const typeLabel = (k) => labelOf("itemTypes", k);
  const UNITS = enumOptions("units").map((u) => u.value);
  const mayAdd = hasPermission("paper_create") || hasPermission("inkAndChemical_create");
  const mayChange = hasPermission("paper_update") || hasPermission("inkAndChemical_update");
  const [rows, setRows] = useState([]);
  const [type, setType] = useState("");
  const [search, setSearch] = useState("");
  const [all, setAll] = useState(false);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const query = new URLSearchParams({ ...(type ? { type } : {}), ...(search.trim() ? { q: search.trim() } : {}), ...(all ? { status: "all" } : {}) }).toString();
      const res = await apiClient.get(`${PATH}${query ? `?${query}` : ""}`);
      setRows(res.data);
    } catch (err) {
      showError("Error", err.response?.data?.message || err.message || "Could not load the materials");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, search, all]);

  useEffect(() => { load(); }, [load]);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const send = async (action, words) => {
    setSaving(true);
    try {
      await action();
      showSuccess("Saved", words);
      setForm(null);
      await load();
    } catch (err) {
      showError("Not saved", err.response?.data?.message || err.message || "Could not save the material");
    } finally {
      setSaving(false);
    }
  };
  const save = () => {
    const { id, code: _code, buyUom, buyFactor, otherUoms = [], ...v } = form;
    const body = { ...v, purchaseUoms: [...(buyUom ? [{ uom: buyUom, factor: buyFactor }] : []), ...otherUoms] };
    return send(() => (id ? apiClient.put(`${PATH}/${id}`, body) : apiClient.post(PATH, body)), `${form.name} saved`);
  };
  const setStatus = (r, status) => send(() => apiClient.post(`${PATH}/${r._id}/status`, { status, reason: status ? undefined : "Not used now" }), `${r.name} ${status ? "is active" : "is inactive"}`);

  return (
    <>
      <Helmet><title>Other Materials | Parthoffset</title></Helmet>
      <FormLayout>
        <SectionLayout>
          <VStack w="100%" alignItems="flex-start" spacing={3}>
            <Text fontSize="sm" color="gray.600">Film, packing and other bought items such as blank CTP plates. Glue and chemicals are in Ink And Chemical, and paper in Paper.</Text>
            <HStack w="100%" justify="space-between">
              <HStack>
                <Input size="sm" maxW="20rem" placeholder="Search name or code" aria-label="Search materials" value={search} onChange={(e) => setSearch(e.target.value)} />
                <FormControl maxW="12rem" data-testid="type-filter">
                  <CustomSelect placeholder="All types" value={type} onChange={(e) => setType(e.target.value)}>
                    {TYPES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                  </CustomSelect>
                </FormControl>
                <Checkbox size="sm" whiteSpace="nowrap" flexShrink={0} isChecked={all} onChange={(e) => setAll(e.target.checked)}>Show inactive</Checkbox>
              </HStack>
              {mayAdd && <CustomButton style={main} onClick={() => setForm(blank())}>Add material</CustomButton>}
            </HStack>
            <Table size="sm">
              <Thead><Tr>{["Code", "Name", "Type", "Stock unit", "Purchase unit", "Inventory", "HSN", "GST %", "Shelf life", "State", ""].map((h) => <Th key={h}>{h}</Th>)}</Tr></Thead>
              <Tbody>
                {rows.map((r) => (
                  <Tr key={r._id}>
                    <Td>{r.code}</Td><Td>{r.name}</Td><Td>{typeLabel(r.itemType)}</Td><Td>{r.stockUom}</Td>
                    <Td>{(r.purchaseUoms || []).map((u) => `1 ${u.uom} = ${u.factor} ${r.stockUom}`).join(", ")}</Td>
                    <Td>{r.stockSection === "floor" ? "Floor" : "Store"}</Td><Td>{r.hsnCode || ""}</Td><Td>{r.gstRate ?? ""}</Td><Td>{r.shelfLifeDays ? `${r.shelfLifeDays} days` : ""}</Td>
                    <Td><Badge colorScheme={r.status === 1 ? "green" : "gray"}>{r.status === 1 ? "Active" : "Inactive"}</Badge></Td>
                    <Td>
                      {mayChange && (
                        <HStack justify="flex-end">
                          <CustomButton variant="outline" style={small} onClick={() => setForm(formOf(r))}>Change</CustomButton>
                          <CustomButton variant="outline" style={small} onClick={() => setStatus(r, r.status === 1 ? 0 : 1)}>{r.status === 1 ? "Deactivate" : "Activate"}</CustomButton>
                        </HStack>
                      )}
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
            {!rows.length && <Text fontSize="sm" color="gray.500">No materials here.</Text>}
          </VStack>
        </SectionLayout>
      </FormLayout>

      <Modal isOpen={!!form} onClose={() => setForm(null)} size="xl">
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? `Change ${form.code}` : "Add material"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={{ base: 1, md: 2 }} spacing={3}>
                {!form.id && (
                  <FormControl data-testid="material-type">
                    <CustomFormLabel>Type</CustomFormLabel>
                    <CustomSelect value={form.itemType} onChange={(e) => set("itemType", e.target.value)}>
                      {TYPES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                    </CustomSelect>
                  </FormControl>
                )}
                <FormControl><CustomFormLabel>Name</CustomFormLabel><Input size="sm" aria-label="Name" value={form.name} onChange={(e) => set("name", e.target.value)} /></FormControl>
                <FormControl data-testid="stock-unit">
                  <CustomFormLabel>Stock unit</CustomFormLabel>
                  <CustomSelect value={form.stockUom} onChange={(e) => set("stockUom", e.target.value)}>
                    {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                  </CustomSelect>
                </FormControl>
                <FormControl data-testid="buy-unit">
                  <CustomFormLabel>Purchase unit</CustomFormLabel>
                  <CustomSelect placeholder="None" value={form.buyUom} onChange={(e) => set("buyUom", e.target.value)}>
                    {UNITS.filter((u) => u !== form.stockUom).map((u) => <option key={u} value={u}>{u}</option>)}
                  </CustomSelect>
                </FormControl>
                {form.buyUom && <FormControl><CustomFormLabel>{`${form.stockUom} in 1 ${form.buyUom}`}</CustomFormLabel><Input size="sm" type="number" min="0" aria-label="Stock in one purchase unit" value={form.buyFactor} onChange={(e) => set("buyFactor", e.target.value)} /></FormControl>}
                <FormControl data-testid="inventory">
                  <CustomFormLabel>Inventory</CustomFormLabel>
                  <CustomSelect value={form.stockSection} onChange={(e) => set("stockSection", e.target.value)}>
                    <option value="store">Store Inventory</option>
                    <option value="floor">Floor Inventory</option>
                  </CustomSelect>
                </FormControl>
                <FormControl><CustomFormLabel>HSN code</CustomFormLabel><Input size="sm" aria-label="HSN code" value={form.hsnCode} onChange={(e) => set("hsnCode", e.target.value)} /></FormControl>
                <FormControl><CustomFormLabel>GST %</CustomFormLabel><Input size="sm" type="number" min="0" aria-label="GST percent" value={form.gstRate} onChange={(e) => set("gstRate", e.target.value)} /></FormControl>
                <FormControl><CustomFormLabel>Shelf life (days)</CustomFormLabel><Input size="sm" type="number" min="0" aria-label="Shelf life" value={form.shelfLifeDays} onChange={(e) => set("shelfLifeDays", e.target.value)} /></FormControl>
              </SimpleGrid>
            </ModalBody>
            <ModalFooter><CustomButton onClick={save} isLoading={saving} style={main}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
