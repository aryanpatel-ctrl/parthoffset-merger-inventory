import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Box, Checkbox, FormControl, HStack, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay,
  Radio, RadioGroup, SimpleGrid, Table, Tbody, Td, Text, Textarea, Th, Thead, Tr, VStack,
} from "@chakra-ui/react";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import { CustomButton, CustomFormLabel, CustomSelect } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { useDebounce } from "../../../../hooks/useDebounce";
import { usePermission } from "../../../../hooks/usePermission";
import { useRemoteSearch, mergeById } from "../../../../hooks/useRemoteSearch";
import useInventoryEnums from "../../../inventory/hooks/useInventoryEnums";

const PATH = "/inventory/storage-policies";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
const shown = (v) => (v === null || v === undefined ? "" : String(v));
const blank = (plantId) => ({ scope: "item", itemType: "ink", itemId: "", plantId, receivingLocationId: "", issueLocationId: "", allowedLocationIds: [], storageConditions: "", floorMin: "", floorMax: "", replenishFromLocationId: "" });
const formOf = (r) => ({
  id: r._id, scope: r.itemId ? "item" : "type", itemType: r.itemType || "ink", itemId: r.itemId || "", itemName: r.itemName || "", plantId: r.plantId, receivingLocationId: r.receivingLocationId || "", issueLocationId: r.issueLocationId || "",
  allowedLocationIds: r.allowedLocationIds || [], storageConditions: r.storageConditions || "", floorMin: shown(r.floorMin), floorMax: shown(r.floorMax), replenishFromLocationId: r.replenishFromLocationId || "",
});

/**
 * Where an item, or a whole item type, is kept at a plant: where it is received and issued, where it may sit, how it must
 * be stored, and for an item marked Floor how much the floor holds and which store fills it. What an item leaves empty
 * comes from its type's row. The forms do not read this yet: they keep asking the place.
 */
export default function StoragePolicy() {
  // The item types: the server's (owner 2026-11-22: never typed here)
  const { options: itemTypeEnums, labelOf: labelOfEnum } = useInventoryEnums();
  const itemTypeOptions = itemTypeEnums("itemTypes");
  const labelOfItemType = (t) => labelOfEnum("itemTypes", t) || t;
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const mayChange = hasPermission("inventoryStock_update");
  const mayAsk = hasPermission("stockTransfer_create");
  const [floorShort, setFloorShort] = useState([]);
  const [asking, setAsking] = useState(false);
  const [rows, setRows] = useState([]);
  const [plants, setPlants] = useState([]);
  const [locations, setLocations] = useState([]);
  const [search, setSearch] = useState("");
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const { found: foundItems, search: searchItems } = useRemoteSearch("/inventory/planning-policies/items", useMemo(() => ({ itemType: form?.itemType }), [form?.itemType]));
  const fixed = !!form?.id;

  // Asked once the typing stops, and only the last question's answer is shown: an earlier one may come back after it
  const asked = useDebounce(search.trim(), 300);
  const lastLoad = useRef(0);
  const load = useCallback(async () => {
    const mine = ++lastLoad.current;
    try {
      const query = asked ? `?${new URLSearchParams({ search: asked }).toString()}` : "";
      const res = await apiClient.get(`${PATH}${query}`);
      if (mine !== lastLoad.current) return;
      setRows(res.data.data);
      setPlants(res.data.plants);
      setLocations(res.data.locations);
      // The floor items below their floor Min (and what a top-up would move): shown above the policies
      const short = await apiClient.get(`${PATH}/floor-top-up`).catch(() => null);
      if (mine === lastLoad.current) setFloorShort(short?.data?.data || []);
    } catch (err) {
      if (mine === lastLoad.current) showError("Error", err.response?.data?.message || err.message || "Could not load the storage policies");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);

  useEffect(() => { load(); }, [load]);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const places = form ? locations.filter((l) => l.plantId === form.plantId) : [];
  const stores = places.filter((l) => l.kind === "store");
  const toggle = (id) => setForm((f) => ({ ...f, allowedLocationIds: f.allowedLocationIds.includes(id) ? f.allowedLocationIds.filter((x) => x !== id) : [...f.allowedLocationIds, id] }));
  const send = async (action, words) => {
    setSaving(true);
    try {
      await action();
      showSuccess("Saved", words);
      setForm(null);
      await load();
    } catch (err) {
      showError("Not saved", err.response?.data?.message || err.message || "Could not save the storage policy");
    } finally {
      setSaving(false);
    }
  };
  const save = () => {
    const { id: _id, scope, itemName: _name, ...values } = form;
    return send(() => apiClient.post(PATH, { ...values, itemId: scope === "item" ? values.itemId : null, itemType: scope === "type" ? values.itemType : null }), "Storage policy saved");
  };
  // Ask the store: a draft stock transfer to the floor for every item below its Min at that plant
  const askStore = async (plantId) => {
    setAsking(true);
    try {
      const res = await apiClient.post(`${PATH}/floor-top-up`, { plantId });
      showSuccess("Floor top-up", res.message || res.data?.message || "Asked the store");
      await load();
    } catch (err) {
      showError("Not asked", err.response?.data?.message || err.message || "Could not ask the store");
    } finally {
      setAsking(false);
    }
  };
  const remove = (r) => send(() => apiClient.delete(`${PATH}/${r._id}`), "Storage policy removed");

  return (
    <>
      <Helmet><title>Storage Policy | Parthoffset</title></Helmet>
      <FormLayout>
        <SectionLayout>
          <VStack w="100%" alignItems="flex-start" spacing={3}>
            <Text fontSize="sm" color="gray.600">Where an item, or a whole item type, is kept at a plant. What an item leaves empty comes from its type. GRN, Material Issue and transfers still ask the place. The floor Min and Max are read: below the Min, the store is asked for a transfer up to the Max.</Text>
            <HStack w="100%" justify="space-between">
              <Input size="sm" maxW="20rem" placeholder="Search item or type" aria-label="Search storage policies" value={search} onChange={(e) => setSearch(e.target.value)} />
              {mayChange && <CustomButton style={main} onClick={() => setForm(blank(plants[0]?._id || ""))}>Add storage policy</CustomButton>}
            </HStack>
            {floorShort.length > 0 && (
              <Box w="100%">
                <HStack justify="space-between" mb={2}>
                  <Text fontSize="sm" fontWeight="semibold">Floor below its Min</Text>
                  {mayAsk && [...new Set(floorShort.filter((f) => f.toMove > 0).map((f) => f.plantId))].map((plantId) => (
                    <CustomButton key={plantId} style={main} isLoading={asking} onClick={() => askStore(plantId)}>
                      {`Ask the store${plants.length > 1 ? ` (${plants.find((p) => p._id === plantId)?.name || "plant"})` : ""}`}
                    </CustomButton>
                  ))}
                </HStack>
                <Table size="sm">
                  <Thead><Tr>{["Item", "On the floor", "Min", "Max", "Asked already", "To move", "From"].map((h) => <Th key={h}>{h}</Th>)}</Tr></Thead>
                  <Tbody>
                    {floorShort.map((f) => (
                      <Tr key={`${f.plantId}-${f.itemId}`}>
                        <Td>{f.itemName}</Td><Td>{`${f.onFloor} ${f.uom}`}</Td><Td>{f.floorMin}</Td><Td>{f.floorMax}</Td><Td>{f.coming ? `${f.coming} ${f.uom}` : ""}</Td>
                        <Td>{f.toMove > 0 ? `${f.toMove} ${f.uom}` : f.coming ? "None more in the store: buy it" : "None in the store: buy it"}</Td><Td>{f.sourceLocationName || ""}</Td>
                      </Tr>
                    ))}
                  </Tbody>
                </Table>
              </Box>
            )}
            <Box w="100%" overflowX="auto">
              <Table size="sm">
                <Thead><Tr>{["Item or type", "Plant", "Receive into", "Issue from", "Allowed", "Conditions", "Floor Min", "Floor Max", "Floor filled from", ""].map((h) => <Th key={h}>{h}</Th>)}</Tr></Thead>
                <Tbody>
                  {rows.map((r) => (
                    <Tr key={r._id}>
                      <Td>{r.itemName || `All ${labelOfItemType(r.itemType)}`}</Td><Td>{r.plantName}</Td><Td>{r.receivingLocationName || ""}</Td><Td>{r.issueLocationName || ""}</Td>
                      <Td>{(r.allowedLocationNames || []).join(", ")}</Td><Td>{r.storageConditions || ""}</Td><Td>{shown(r.floorMin)}</Td><Td>{shown(r.floorMax)}</Td><Td>{r.replenishFromLocationName || ""}</Td>
                      <Td>
                        {mayChange && (
                          <HStack justify="flex-end">
                            <CustomButton variant="outline" style={small} onClick={() => setForm(formOf(r))}>Change</CustomButton>
                            <CustomButton variant="outline" style={small} onClick={() => remove(r)}>Remove</CustomButton>
                          </HStack>
                        )}
                      </Td>
                    </Tr>
                  ))}
                </Tbody>
              </Table>
              {!rows.length && <Text fontSize="sm" color="gray.500" py={3}>No storage policies here. An item with none is kept wherever each form says.</Text>}
            </Box>
          </VStack>
        </SectionLayout>
      </FormLayout>

      <Modal isOpen={!!form} onClose={() => setForm(null)} size="2xl">
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{fixed ? `Change ${form.itemName || `All ${labelOfItemType(form.itemType)}`}` : "Add storage policy"}</ModalHeader>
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
                    <FormControl data-testid="storage-type">
                      <CustomFormLabel>Item type</CustomFormLabel>
                      <CustomSelect value={form.itemType} onChange={(e) => setForm((f) => ({ ...f, itemType: e.target.value, itemId: "" }))}>
                        {itemTypeOptions.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                      </CustomSelect>
                    </FormControl>
                  )}
                  {!fixed && form.scope === "item" && (
                    <FormControl data-testid="storage-item">
                      <CustomFormLabel>Item</CustomFormLabel>
                      <CustomSelect isSearchable onSearch={searchItems} placeholder="Search item" value={form.itemId} onChange={(e) => set("itemId", e.target.value)}>
                        {mergeById([], foundItems).map((i) => <option key={i._id} value={i._id}>{`${i.said || i.name}${i.code ? ` (${i.code})` : ""}`}</option>)}
                      </CustomSelect>
                    </FormControl>
                  )}
                  <FormControl data-testid="storage-plant">
                    <CustomFormLabel>Plant</CustomFormLabel>
                    <CustomSelect isReadOnly={fixed} placeholder="Choose the plant" value={form.plantId} onChange={(e) => setForm((f) => ({ ...f, plantId: e.target.value, receivingLocationId: "", issueLocationId: "", replenishFromLocationId: "", allowedLocationIds: [] }))}>
                      {plants.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
                    </CustomSelect>
                  </FormControl>
                  <FormControl data-testid="receiving-location">
                    <CustomFormLabel>Receive into</CustomFormLabel>
                    <CustomSelect placeholder="Not set" value={form.receivingLocationId} onChange={(e) => set("receivingLocationId", e.target.value)}>
                      {stores.map((l) => <option key={l._id} value={l._id}>{l.name}</option>)}
                    </CustomSelect>
                  </FormControl>
                  <FormControl data-testid="issue-location">
                    <CustomFormLabel>Issue from</CustomFormLabel>
                    <CustomSelect placeholder="Not set" value={form.issueLocationId} onChange={(e) => set("issueLocationId", e.target.value)}>
                      {places.map((l) => <option key={l._id} value={l._id}>{l.name}</option>)}
                    </CustomSelect>
                  </FormControl>
                </SimpleGrid>
                <FormControl>
                  <CustomFormLabel>Allowed locations (none ticked: anywhere)</CustomFormLabel>
                  <HStack spacing={4} flexWrap="wrap">
                    {places.map((l) => <Checkbox key={l._id} size="sm" isChecked={form.allowedLocationIds.includes(l._id)} onChange={() => toggle(l._id)}>{l.name}</Checkbox>)}
                  </HStack>
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Storage conditions</CustomFormLabel>
                  <Textarea size="sm" rows={2} aria-label="Storage conditions" value={form.storageConditions} onChange={(e) => set("storageConditions", e.target.value)} />
                </FormControl>
                {form.scope === "item" && (
                  <SimpleGrid w="100%" columns={{ base: 1, md: 3 }} spacing={3}>
                    <FormControl><CustomFormLabel>Floor Min</CustomFormLabel><Input size="sm" type="number" min="0" aria-label="Floor Min" value={form.floorMin} onChange={(e) => set("floorMin", e.target.value)} /></FormControl>
                    <FormControl><CustomFormLabel>Floor Max</CustomFormLabel><Input size="sm" type="number" min="0" aria-label="Floor Max" value={form.floorMax} onChange={(e) => set("floorMax", e.target.value)} /></FormControl>
                    <FormControl data-testid="replenish-location">
                      <CustomFormLabel>Floor filled from</CustomFormLabel>
                      <CustomSelect placeholder="Not set" value={form.replenishFromLocationId} onChange={(e) => set("replenishFromLocationId", e.target.value)}>
                        {stores.map((l) => <option key={l._id} value={l._id}>{l.name}</option>)}
                      </CustomSelect>
                    </FormControl>
                  </SimpleGrid>
                )}
              </VStack>
            </ModalBody>
            <ModalFooter><CustomButton onClick={save} isLoading={saving} style={main}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
