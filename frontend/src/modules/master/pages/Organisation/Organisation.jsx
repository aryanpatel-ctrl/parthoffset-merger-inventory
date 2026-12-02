import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Badge, Box, Checkbox, FormControl, HStack, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay,
  SimpleGrid, Table, Tbody, Td, Text, Th, Thead, Tr, VStack,
} from "@chakra-ui/react";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import { CustomButton, CustomFormLabel, CustomSelect } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";

const PATH = "/inventory/organisation";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
const StatusBadge = ({ status }) => <Badge colorScheme={status === 1 ? "green" : "gray"}>{status === 1 ? "Active" : "Inactive"}</Badge>;

/** One field of the edit form */
const Field = ({ label, value, onChange, ...rest }) => (
  <FormControl>
    <CustomFormLabel>{label}</CustomFormLabel>
    <Input size="sm" aria-label={label} value={value ?? ""} onChange={(e) => onChange(e.target.value)} {...rest} />
  </FormControl>
);

/**
 * A plant's locations in tree order (racks and bins, ERPNext's Warehouse tree): each group followed by what sits under
 * it, by code, with its depth; a location whose group is not in the list starts a branch of its own
 */
const treeRows = (locations) => {
  const ids = new Set(locations.map((l) => l._id));
  const under = new Map();
  locations.forEach((l) => {
    const key = l.parentId && ids.has(l.parentId) ? l.parentId : "";
    under.set(key, [...(under.get(key) || []), l]);
  });
  const out = [];
  const walk = (key, depth, seen) => (under.get(key) || []).slice().sort((a, b) => String(a.code).localeCompare(String(b.code))).forEach((l) => {
    if (seen.has(l._id)) return;
    out.push({ ...l, depth });
    walk(l._id, depth + 1, new Set([...seen, l._id]));
  });
  walk("", 0, new Set());
  return out;
};
/** The ids under a location, at every depth (it can't be moved under one of them) */
const branchOf = (locations, id) => {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    locations.forEach((l) => { if (l.parentId && out.has(l.parentId) && !out.has(l._id)) { out.add(l._id); grew = true; } });
  }
  return out;
};

/**
 * The company, its plants and their storage locations. Names, GSTIN and addresses can change, with the change kept in the
 * audit log; codes and a location's kind stay, because documents and stock depend on them. A plant or location is
 * deactivated with a reason, never deleted, and not while it holds stock. A location may be a group holding racks and
 * bins (Main store › Rack A › Bin 3): stock is kept only in the lowest level, so the stock screens offer only those.
 */
export default function Organisation() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const mayChange = hasPermission("inventoryLocation_update");
  const [companies, setCompanies] = useState([]);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiClient.get(PATH);
      setCompanies(res.data);
    } catch (err) {
      showError("Error", err.response?.data?.message || err.message || "Could not load the organisation");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { load(); }, [load]);
  // What a location is for, in the server's words (never a list typed here)
  const [kinds, setKinds] = useState([]);
  useEffect(() => { apiClient.get(`${PATH}/location-kinds`).then((res) => setKinds(res?.data?.kinds || [])).catch(() => setKinds([])); }, []);
  const kindLabel = Object.fromEntries(kinds.map((k) => [k.value, k.label]));
  // ERPNext's Default Holiday List of a company and a plant (Master › Holiday List: the active ones)
  const [holidayLists, setHolidayLists] = useState([]);
  useEffect(() => { apiClient.get("/inventory/holiday-lists/options").then((res) => setHolidayLists(res?.data || [])).catch(() => setHolidayLists([])); }, []);
  const listName = (id) => holidayLists.find((l) => l._id === id)?.holidayListName;

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const send = async (action, words) => {
    setSaving(true);
    try {
      await action();
      showSuccess("Saved", words);
      setForm(null);
      await load();
    } catch (err) {
      showError("Not saved", err.response?.data?.message || err.message || "Could not save");
    } finally {
      setSaving(false);
    }
  };

  const save = () => {
    const { type, id, title: _title, plantLocations: _locations, parentKind: _parentKind, ...v } = form;
    const calls = {
      company: () => apiClient.put(`${PATH}/companies/${id}`, v),
      plant: () => (id ? apiClient.put(`${PATH}/plants/${id}`, v) : apiClient.post(`${PATH}/plants`, v)),
      location: () => (id ? apiClient.put(`${PATH}/locations/${id}`, v) : apiClient.post(`${PATH}/locations`, v)),
      plantStatus: () => apiClient.post(`${PATH}/plants/${id}/status`, v),
      locationStatus: () => apiClient.post(`${PATH}/locations/${id}/status`, v),
    };
    return send(calls[type], "Organisation saved");
  };
  const activate = (kind, row) => send(() => apiClient.post(`${PATH}/${kind}/${row._id}/status`, { status: 1 }), `${row.name} is active`);

  return (
    <>
      <Helmet><title>Organisation | Parthoffset</title></Helmet>
      <FormLayout>
        <SectionLayout>
          <VStack w="100%" alignItems="stretch" spacing={5}>
            <Text fontSize="sm" color="gray.600">Your company, plants and storage locations. Every change is kept in the audit log. Codes don&apos;t change, because documents and stock depend on them.</Text>
            {companies.map((c) => (
              <Box key={c._id} data-testid="company">
                <HStack justify="space-between" mb={2}>
                  <Box>
                    <Text fontWeight="semibold">{c.name} <Text as="span" fontSize="xs" color="gray.500">({c.code})</Text></Text>
                    <Text fontSize="xs" color="gray.600">{[c.legalName, c.gstin && `GSTIN ${c.gstin}`, c.timeZone, c.defaultHolidayListId && `Default Holiday List: ${listName(c.defaultHolidayListId) || "inactive list"}`].filter(Boolean).join(" · ")}</Text>
                  </Box>
                  {mayChange && (
                    <HStack>
                      <CustomButton variant="outline" style={main} onClick={() => setForm({ type: "company", id: c._id, title: `Change ${c.name}`, name: c.name, legalName: c.legalName, gstin: c.gstin, timeZone: c.timeZone, defaultHolidayListId: c.defaultHolidayListId || "" })}>Change company</CustomButton>
                      <CustomButton style={main} onClick={() => setForm({ type: "plant", title: "Add plant", companyId: c._id, code: "", name: "", address: "" })}>Add plant</CustomButton>
                    </HStack>
                  )}
                </HStack>
                {c.plants.map((p) => (
                  <Box key={p._id} borderWidth="1px" borderRadius="md" p={3} mb={3} data-testid={`plant-${p.code}`}>
                    <HStack justify="space-between" mb={2}>
                      <Box>
                        <Text fontWeight="medium">{p.name} <Text as="span" fontSize="xs" color="gray.500">({p.code})</Text> <StatusBadge status={p.status} /></Text>
                        {p.address && <Text fontSize="xs" color="gray.600">{p.address}</Text>}
                        <Text fontSize="xs" color="gray.600">{`Default Holiday List: ${p.defaultHolidayListId ? listName(p.defaultHolidayListId) || "inactive list" : "the company's"}`}</Text>
                      </Box>
                      {mayChange && (
                        <HStack>
                          <CustomButton variant="outline" style={small} onClick={() => setForm({ type: "plant", id: p._id, title: `Change ${p.name}`, name: p.name, address: p.address, defaultHolidayListId: p.defaultHolidayListId || "" })}>Change</CustomButton>
                          {p.status === 1
                            ? <CustomButton variant="outline" style={small} onClick={() => setForm({ type: "plantStatus", id: p._id, title: `Deactivate ${p.name}`, status: 0, reason: "" })}>Deactivate</CustomButton>
                            : <CustomButton variant="outline" style={small} onClick={() => activate("plants", p)}>Activate</CustomButton>}
                          <CustomButton style={small} onClick={() => setForm({ type: "location", title: `New Warehouse in ${p.name}`, plantId: p._id, plantLocations: p.storageLocations, code: "", name: "", kind: "store", parentId: "", isGroup: false })}>Add Warehouse</CustomButton>
                        </HStack>
                      )}
                    </HStack>
                    <Table size="sm">
                      <Thead><Tr>{["Code", "Warehouse", "Warehouse Type", "Is Group", "State", ""].map((h) => <Th key={h}>{h}</Th>)}</Tr></Thead>
                      <Tbody>
                        {treeRows(p.storageLocations).map((l) => (
                          <Tr key={l._id} data-testid={`location-${l.code}`}>
                            <Td>{l.code}</Td>
                            <Td>
                              <Text as="span" pl={`${l.depth * 1.25}rem`} title={l.path || l.name}>
                                {l.depth > 0 && <Text as="span" color="gray.400" mr={1}>└</Text>}
                                {l.warehouseName || l.name}
                              </Text>
                            </Td>
                            <Td>{kindLabel[l.kind] || l.kind}</Td>
                            {/* ERPNext's tree: a group node holds child warehouses; a ledger node holds the stock */}
                            <Td>{l.isGroup ? <Badge colorScheme="purple" fontSize="0.6rem">Group</Badge> : <Text as="span" fontSize="xs" color="gray.500">Ledger</Text>}</Td><Td><StatusBadge status={l.status} /></Td>
                            <Td>
                              {mayChange && (
                                <HStack justify="flex-end">
                                  {l.isGroup && l.status === 1 && (
                                    <CustomButton style={small} onClick={() => setForm({ type: "location", title: `Add Child to ${l.warehouseName || l.name}`, plantId: p._id, plantLocations: p.storageLocations, code: "", name: "", kind: l.kind, parentId: l._id, parentKind: l.kind, isGroup: false })}>Add Child</CustomButton>
                                  )}
                                  <CustomButton variant="outline" style={small} onClick={() => setForm({ type: "location", id: l._id, title: `Change ${l.name}`, name: l.name, kind: l.kind, plantLocations: p.storageLocations, parentId: l.parentId || "", isGroup: !!l.isGroup })}>Change</CustomButton>
                                  {l.status === 1
                                    ? <CustomButton variant="outline" style={small} onClick={() => setForm({ type: "locationStatus", id: l._id, title: `Deactivate ${l.name}`, status: 0, reason: "" })}>Deactivate</CustomButton>
                                    : <CustomButton variant="outline" style={small} onClick={() => activate("locations", l)}>Activate</CustomButton>}
                                </HStack>
                              )}
                            </Td>
                          </Tr>
                        ))}
                      </Tbody>
                    </Table>
                  </Box>
                ))}
              </Box>
            ))}
          </VStack>
        </SectionLayout>
      </FormLayout>

      <Modal isOpen={!!form} onClose={() => setForm(null)} size="xl">
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.title}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={{ base: 1, md: 2 }} spacing={3}>
                {form.type === "company" && (
                  <>
                    <Field label="Name" value={form.name} onChange={(v) => set("name", v)} />
                    <Field label="Legal name" value={form.legalName} onChange={(v) => set("legalName", v)} />
                    <Field label="GSTIN" value={form.gstin} onChange={(v) => set("gstin", v)} />
                    <Field label="Time zone" value={form.timeZone} onChange={(v) => set("timeZone", v)} />
                  </>
                )}
                {(form.type === "plant" || form.type === "location") && !form.id && <Field label="Code" value={form.code} onChange={(v) => set("code", v.toUpperCase())} />}
                {(form.type === "plant" || form.type === "location") && <Field label="Name" value={form.name} onChange={(v) => set("name", v)} />}
                {form.type === "plant" && <Field label="Address" value={form.address} onChange={(v) => set("address", v)} />}
                {(form.type === "company" || (form.type === "plant" && form.id)) && (
                  <FormControl>
                    <CustomFormLabel>Default Holiday List</CustomFormLabel>
                    {/* The days its machines are not booked on (a machine may name its own; a plant without one: its company's) */}
                    <CustomSelect aria-label="Default Holiday List" value={form.defaultHolidayListId || ""} onChange={(e) => set("defaultHolidayListId", e.target.value)}>
                      <option value="">{form.type === "plant" ? "None (the company's)" : "None"}</option>
                      {form.defaultHolidayListId && !holidayLists.some((l) => l._id === form.defaultHolidayListId) && <option value={form.defaultHolidayListId}>Its list (inactive)</option>}
                      {holidayLists.map((l) => <option key={l._id} value={l._id}>{l.holidayListName}</option>)}
                    </CustomSelect>
                  </FormControl>
                )}
                {form.type === "location" && !form.id && !form.parentId && (
                  <FormControl>
                    <CustomFormLabel>Warehouse Type</CustomFormLabel>
                    <CustomSelect value={form.kind} onChange={(e) => set("kind", e.target.value)}>
                      {kinds.filter((k) => k.addable).map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
                    </CustomSelect>
                  </FormControl>
                )}
                {form.type === "location" && (
                  <FormControl>
                    <CustomFormLabel>Parent Warehouse</CustomFormLabel>
                    {/* The active groups of this plant and kind; a location can't go under itself or its own racks and bins */}
                    <CustomSelect aria-label="Parent Warehouse" value={form.parentId || ""} onChange={(e) => {
                      const parent = (form.plantLocations || []).find((l) => l._id === e.target.value);
                      setForm((f) => ({ ...f, parentId: e.target.value, ...(parent && !f.id ? { kind: parent.kind } : {}) }));
                    }}>
                      <option value="">None (top level)</option>
                      {(() => {
                        const own = form.id ? branchOf(form.plantLocations || [], form.id) : new Set();
                        return (form.plantLocations || [])
                          // A saved location keeps its kind, so only groups of its kind; a new one takes its group's kind
                          .filter((l) => l.isGroup && l.status === 1 && !own.has(l._id) && (!form.id || l.kind === form.kind))
                          .sort((a, b) => String(a.path || a.name).localeCompare(String(b.path || b.name)))
                          .map((l) => <option key={l._id} value={l._id}>{l.path || l.name}</option>);
                      })()}
                    </CustomSelect>
                  </FormControl>
                )}
                {form.type === "location" && (
                  <FormControl>
                    <CustomFormLabel>Is Group</CustomFormLabel>
                    <Checkbox size="sm" isChecked={!!form.isGroup} onChange={(e) => set("isGroup", e.target.checked)}>
                      <Text fontSize="xs">Child warehouses (racks, bins) go under a group; stock is kept only in a ledger warehouse, never in a group</Text>
                    </Checkbox>
                  </FormControl>
                )}
                {(form.type === "plantStatus" || form.type === "locationStatus") && <Field label="Reason" value={form.reason} onChange={(v) => set("reason", v)} />}
              </SimpleGrid>
            </ModalBody>
            <ModalFooter>
              <CustomButton onClick={save} isLoading={saving} style={main}>Save</CustomButton>
            </ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
