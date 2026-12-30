import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Badge, Box, Checkbox, FormControl, HStack, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay,
  Radio, RadioGroup, SimpleGrid, Table, Tbody, Td, Text, Th, Thead, Tr, VStack,
} from "@chakra-ui/react";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import { CustomButton, CustomFormLabel, CustomSelect } from "../../../../shared/components/forms";
import Pagination from "../../../../Admin/components/Pagination";
import apiClient from "../../../../api/client";
import { saveFile } from "../../../../shared/doc/saveFile";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import { useRemoteSearch, mergeById } from "../../../../hooks/useRemoteSearch";
import useInventoryEnums from "../../../inventory/hooks/useInventoryEnums";
import { companyTimeZone } from "../../../../utils/companyTime";

const PATH = "/inventory/planning-policies";
const STATES = { in_force: ["In force", "green"], waiting: ["Starts later", "blue"], ended: ["Ended", "gray"], removed: ["Removed", "red"] };
/** The figures only an item can have: on a whole type one number would fit no item */
const ITEM_ONLY = ["reorderPoint", "reorderQty", "maxStock"];
const FIGURES = [["reorderPoint", "Reorder point (Min)"], ["reorderQty", "Reorder quantity"], ["maxStock", "Max"], ["safetyStock", "Safety stock"], ["leadTimeDays", "Lead time (days)"], ["bufferDays", "Buffer Time (days)"], ["moq", "Minimum order quantity"], ["packMultiple", "Pack multiple"]];
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: companyTimeZone() });
const shown = (v) => (v === null || v === undefined ? "" : String(v));
const blank = () => ({ scope: "item", itemType: "ink", itemId: "", itemName: "", plantId: "", buyingType: "", lotSizing: "", reviewMethod: "", reviewDays: "", preferredSupplierId: "", autoRequisition: false, effectiveFrom: today(), effectiveTo: "", ...Object.fromEntries(FIGURES.map(([k]) => [k, ""])) });

/** A row's form: the same item, type and plant, its figures, from today (a change is a new version) */
const formOf = (r) => ({
  ...blank(), scope: r.itemId ? "item" : "type", itemType: r.itemType || "ink", itemId: r.itemId || "", itemName: r.itemName || "", plantId: r.plantId || "", buyingType: r.buyingType || "", lotSizing: r.lotSizing || "", reviewMethod: r.reviewMethod || "", reviewDays: shown(r.reviewDays),
  preferredSupplierId: r.preferredSupplierId || "", autoRequisition: !!r.autoRequisition, ...Object.fromEntries(FIGURES.map(([k]) => [k, shown(r[k])])),
});

/**
 * How an item, or a whole item type, is planned and bought, at a plant or the whole company, from a date. A change is a
 * new version from its start date; the old one stays in the history. Each figure comes from the most specific row that
 * has it, so an empty figure here leaves the wider row's in force.
 */
export default function PlanningPolicy() {
  // The item types: the server's (owner 2026-11-22: never typed here)
  const { options: itemTypeEnums, labelOf: labelOfEnum } = useInventoryEnums();
  const itemTypeOptions = itemTypeEnums("itemTypes");
  const labelOfItemType = (t) => labelOfEnum("itemTypes", t) || t;
  // Buying type, lot sizing and review method: the server's lists too
  const buyingTypes = itemTypeEnums("buyingTypes");
  const lotSizings = itemTypeEnums("lotSizings");
  const reviewMethods = itemTypeEnums("reviewMethods");
  const buyingLabel = (v) => buyingTypes.find((o) => o.value === v)?.label || "";
  const lotLabel = (v) => lotSizings.find((o) => o.value === v)?.label.split(" (")[0] || "";
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const mayChange = hasPermission("inventoryStock_update");
  const [rows, setRows] = useState([]);
  const [plants, setPlants] = useState([]);
  const [search, setSearch] = useState("");
  const [history, setHistory] = useState(false);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);
  const [total, setTotal] = useState(0);
  const asked = useRef(0);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef(null);
  const { found: foundItems, search: searchItems } = useRemoteSearch(`${PATH}/items`, useMemo(() => ({ itemType: form?.itemType }), [form?.itemType]));
  const { found: foundSuppliers, search: searchSuppliers } = useRemoteSearch("/supplier/dropdown");
  const fixed = !!form?.fixed;

  const load = useCallback(async () => {
    // Only the last asked is shown (typing asks several)
    const turn = ++asked.current;
    try {
      const query = new URLSearchParams({ page: String(page), limit: String(limit), ...(search.trim() ? { search: search.trim() } : {}), ...(history ? { history: "1" } : {}) }).toString();
      const res = await apiClient.get(`${PATH}?${query}`);
      if (turn !== asked.current) return;
      // The last row of the last page removed: the page before it
      if (!res.data.data.length && page > 1) return setPage(Math.max(1, Math.ceil(res.data.total / limit)));
      setRows(res.data.data);
      setTotal(res.data.total);
      setPlants(res.data.plants);
    } catch (err) {
      showError("Error", err.response?.data?.message || err.message || "Could not load the planning policies");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, history, page, limit]);

  useEffect(() => { load(); }, [load]);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const save = async () => {
    setSaving(true);
    try {
      const { scope, fixed: _fixed, itemName: _name, ...values } = form;
      await apiClient.post(PATH, { ...values, itemId: scope === "item" ? values.itemId : null, itemType: scope === "type" ? values.itemType : null });
      showSuccess("Saved", "Planning policy saved");
      setForm(null);
      await load();
    } catch (err) {
      showError("Error", err.response?.data?.message || err.message || "Could not save the policy");
    } finally {
      setSaving(false);
    }
  };
  const download = async () => {
    try {
      await saveFile(`${PATH}/export`, "PlanningPolicies.xlsx");
    } catch (err) {
      showError("Error", err.response?.data?.message || err.message || "Could not download the file");
    }
  };
  const upload = async (file) => {
    if (!file) return;
    const body = new FormData();
    body.append("file", file);
    setUploading(true);
    try {
      const res = await apiClient.upload(`${PATH}/import`, body);
      showSuccess("Loaded", res.message || "File loaded");
      await load();
    } catch (err) {
      showError("Not loaded", err.response?.data?.message || err.message || "Could not load the file");
    } finally {
      setUploading(false);
    }
  };
  const remove = async (r) => {
    try {
      await apiClient.delete(`${PATH}/${r._id}`);
      showSuccess("Removed", "Planning policy removed");
      await load();
    } catch (err) {
      showError("Error", err.response?.data?.message || err.message || "Could not remove the policy");
    }
  };

  return (
    <>
      <Helmet><title>Planning Policy | Parthoffset</title></Helmet>
      <FormLayout>
        <SectionLayout>
          <VStack w="100%" alignItems="flex-start" spacing={3}>
            <Text fontSize="sm" color="gray.600">
              How an item, or a whole item type, is planned and bought. The most specific row wins for each figure. A figure left empty comes from the wider row.
            </Text>
            <HStack w="100%" justify="space-between">
              <HStack>
                <Input size="sm" maxW="20rem" placeholder="Search item or type" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} aria-label="Search policies" />
                <Checkbox size="sm" whiteSpace="nowrap" flexShrink={0} isChecked={history} onChange={(e) => { setHistory(e.target.checked); setPage(1); }}>Show history</Checkbox>
              </HStack>
              <HStack>
                <CustomButton variant="outline" onClick={download} style={{ height: "1.5rem", fontSize: "0.75rem" }}>Download Excel</CustomButton>
                {mayChange && (
                  <>
                    <input ref={fileInput} data-testid="policy-file" type="file" accept=".xlsx" hidden onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ""; }} />
                    <CustomButton variant="outline" isLoading={uploading} onClick={() => fileInput.current?.click()} style={{ height: "1.5rem", fontSize: "0.75rem" }}>Upload Excel</CustomButton>
                    <CustomButton onClick={() => setForm(blank())} style={{ height: "1.5rem", fontSize: "0.75rem" }}>Add policy</CustomButton>
                  </>
                )}
              </HStack>
            </HStack>
            <Box w="100%" overflowX="auto">
              <Table size="sm">
                <Thead><Tr>{["Item or type", "Plant", "Buying type", "Min", "Max", "Lot sizing", "Review", "Safety stock", "Lead days", "MOQ", "Pack", "Supplier", "From", "To", "State", ""].map((h) => <Th key={h}>{h}</Th>)}</Tr></Thead>
                <Tbody>
                  {rows.map((r) => {
                    const [word, colour] = STATES[r.state] || [r.state, "gray"];
                    const live = r.state === "in_force" || r.state === "waiting";
                    return (
                      <Tr key={r._id}>
                        <Td>{r.itemName || `All ${labelOfItemType(r.itemType)}`}</Td>
                        <Td>{r.plantName || "Whole company"}</Td>
                        <Td>{buyingLabel(r.buyingType)}</Td>
                        <Td>{shown(r.reorderPoint)}</Td>
                        <Td>{shown(r.maxStock)}</Td>
                        <Td>{lotLabel(r.lotSizing)}</Td>
                        <Td>{r.reviewMethod === "periodic" ? `Every ${r.reviewDays} days` : r.reviewMethod === "continuous" ? "Continuous" : ""}</Td>
                        <Td>{shown(r.safetyStock)}</Td>
                        <Td>{shown(r.leadTimeDays)}</Td>
                        <Td>{shown(r.moq)}</Td>
                        <Td>{shown(r.packMultiple)}</Td>
                        <Td>{r.preferredSupplierName || ""}</Td>
                        <Td>{r.effectiveFrom}</Td>
                        <Td>{r.effectiveTo || ""}</Td>
                        <Td><Badge colorScheme={colour}>{word}</Badge></Td>
                        <Td>
                          {mayChange && live && (
                            <HStack>
                              <CustomButton variant="outline" onClick={() => setForm({ ...formOf(r), fixed: true })} style={{ height: "1.25rem", fontSize: "0.7rem" }}>Change</CustomButton>
                              <CustomButton variant="outline" onClick={() => remove(r)} style={{ height: "1.25rem", fontSize: "0.7rem" }}>Remove</CustomButton>
                            </HStack>
                          )}
                        </Td>
                      </Tr>
                    );
                  })}
                </Tbody>
              </Table>
              {!rows.length && <Text fontSize="sm" color="gray.500" py={3}>No policies here. An item with none is bought as it is today.</Text>}
            </Box>
            <Pagination page={page} setPage={setPage} lastPage={Math.max(1, Math.ceil(total / limit))} totalDocs={total} limit={limit} setLimit={setLimit} />
          </VStack>
        </SectionLayout>
      </FormLayout>

      <Modal isOpen={!!form} onClose={() => setForm(null)} size="2xl">
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{fixed ? `Change ${form.itemName || `All ${labelOfItemType(form.itemType)}`}` : "Add planning policy"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <VStack alignItems="flex-start" spacing={3}>
                {!fixed && (
                  <RadioGroup size="sm" value={form.scope} onChange={(v) => set("scope", v)}>
                    <HStack spacing={4}><Radio value="item">One item</Radio><Radio value="type">Whole item type</Radio></HStack>
                  </RadioGroup>
                )}
                <SimpleGrid w="100%" columns={{ base: 1, md: 2 }} spacing={3}>
                  {!fixed && (
                    <FormControl>
                      <CustomFormLabel>Item type</CustomFormLabel>
                      <CustomSelect value={form.itemType} onChange={(e) => setForm((f) => ({ ...f, itemType: e.target.value, itemId: "" }))}>
                        {itemTypeOptions.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                      </CustomSelect>
                    </FormControl>
                  )}
                  {!fixed && form.scope === "item" && (
                    <FormControl data-testid="policy-item">
                      <CustomFormLabel>Item</CustomFormLabel>
                      <CustomSelect isSearchable onSearch={searchItems} placeholder="Search item" value={form.itemId} onChange={(e) => set("itemId", e.target.value)}>
                        {mergeById([], foundItems).map((i) => <option key={i._id} value={i._id}>{`${i.name}${i.code ? ` (${i.code})` : ""}`}</option>)}
                      </CustomSelect>
                    </FormControl>
                  )}
                  <FormControl>
                    <CustomFormLabel>Plant</CustomFormLabel>
                    <CustomSelect isReadOnly={fixed} placeholder="Whole company" value={form.plantId} onChange={(e) => set("plantId", e.target.value)}>
                      {plants.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
                    </CustomSelect>
                  </FormControl>
                  <FormControl>
                    <CustomFormLabel>Buying type</CustomFormLabel>
                    <CustomSelect placeholder="Not set" value={form.buyingType} onChange={(e) => set("buyingType", e.target.value)}>
                      {buyingTypes.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </CustomSelect>
                  </FormControl>
                  <FormControl data-testid="lot-sizing">
                    <CustomFormLabel>Lot sizing</CustomFormLabel>
                    <CustomSelect placeholder="Not set" value={form.lotSizing} onChange={(e) => set("lotSizing", e.target.value)}>
                      {lotSizings.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </CustomSelect>
                  </FormControl>
                  <FormControl data-testid="review-method">
                    <CustomFormLabel>Review method</CustomFormLabel>
                    <CustomSelect placeholder="Not set" value={form.reviewMethod} onChange={(e) => setForm((f) => ({ ...f, reviewMethod: e.target.value, reviewDays: e.target.value === "periodic" ? f.reviewDays : "" }))}>
                      {reviewMethods.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </CustomSelect>
                  </FormControl>
                  {form.reviewMethod === "periodic" && (
                    <FormControl>
                      <CustomFormLabel>Review every (days)</CustomFormLabel>
                      <Input size="sm" type="number" min="1" aria-label="Review every" value={form.reviewDays} onChange={(e) => set("reviewDays", e.target.value)} />
                    </FormControl>
                  )}
                  {FIGURES.filter(([k]) => form.scope === "item" || !ITEM_ONLY.includes(k)).map(([k, label]) => (
                    <FormControl key={k}>
                      <CustomFormLabel>{label}</CustomFormLabel>
                      <Input size="sm" type="number" min="0" aria-label={label} value={form[k]} onChange={(e) => set(k, e.target.value)} />
                    </FormControl>
                  ))}
                  <FormControl>
                    <CustomFormLabel>Preferred supplier</CustomFormLabel>
                    <CustomSelect isSearchable onSearch={searchSuppliers} placeholder="None" value={form.preferredSupplierId} onChange={(e) => set("preferredSupplierId", e.target.value)}>
                      {mergeById([], foundSuppliers).map((s) => <option key={s._id} value={s._id}>{s.name || s.label}</option>)}
                    </CustomSelect>
                  </FormControl>
                  <FormControl>
                    <CustomFormLabel>Start date</CustomFormLabel>
                    <Input size="sm" type="date" min={today()} aria-label="Start date" value={form.effectiveFrom} onChange={(e) => set("effectiveFrom", e.target.value)} />
                  </FormControl>
                  <FormControl>
                    <CustomFormLabel>End date</CustomFormLabel>
                    <Input size="sm" type="date" aria-label="End date" value={form.effectiveTo} onChange={(e) => set("effectiveTo", e.target.value)} />
                  </FormControl>
                </SimpleGrid>
                <Checkbox size="sm" isChecked={form.autoRequisition} onChange={(e) => set("autoRequisition", e.target.checked)}>Create requisitions automatically</Checkbox>
                {fixed && <Text fontSize="xs" color="gray.600">Saved from the start date as a new version. The old one stays in the history. Jobs already released are not changed.</Text>}
              </VStack>
            </ModalBody>
            <ModalFooter>
              <CustomButton onClick={save} isLoading={saving} style={{ height: "1.5rem", fontSize: "0.75rem" }}>Save</CustomButton>
            </ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
