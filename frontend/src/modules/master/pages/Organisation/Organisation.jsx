import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Badge, Box, FormControl, HStack, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay,
  SimpleGrid, Table, Tbody, Td, Text, Th, Thead, Tr, VStack,
} from "@chakra-ui/react";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import { CustomButton, CustomFormLabel, CustomSelect } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";

const PATH = "/inventory/organisation";
const KINDS = [["store", "Store"], ["production", "Production Floor"], ["quarantine", "Quarantine"], ["scrap", "Scrap"], ["transit", "In transit"], ["fg", "Finished goods"], ["dispatch", "Dispatch"], ["tooling", "Tooling store"]];
const kindLabel = { ...Object.fromEntries(KINDS), wip: "Work in process", vendor: "At a job worker" };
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
 * The company, its plants and their storage locations. Names, GSTIN and addresses can change, with the change kept in the
 * audit log; codes and a location's kind stay, because documents and stock depend on them. A plant or location is
 * deactivated with a reason, never deleted, and not while it holds stock.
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
    const { type, id, title: _title, ...v } = form;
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
                    <Text fontSize="xs" color="gray.600">{[c.legalName, c.gstin && `GSTIN ${c.gstin}`, c.timeZone].filter(Boolean).join(" · ")}</Text>
                  </Box>
                  {mayChange && (
                    <HStack>
                      <CustomButton variant="outline" style={main} onClick={() => setForm({ type: "company", id: c._id, title: `Change ${c.name}`, name: c.name, legalName: c.legalName, gstin: c.gstin, timeZone: c.timeZone })}>Change company</CustomButton>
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
                      </Box>
                      {mayChange && (
                        <HStack>
                          <CustomButton variant="outline" style={small} onClick={() => setForm({ type: "plant", id: p._id, title: `Change ${p.name}`, name: p.name, address: p.address })}>Change</CustomButton>
                          {p.status === 1
                            ? <CustomButton variant="outline" style={small} onClick={() => setForm({ type: "plantStatus", id: p._id, title: `Deactivate ${p.name}`, status: 0, reason: "" })}>Deactivate</CustomButton>
                            : <CustomButton variant="outline" style={small} onClick={() => activate("plants", p)}>Activate</CustomButton>}
                          <CustomButton style={small} onClick={() => setForm({ type: "location", title: `Add location to ${p.name}`, plantId: p._id, code: "", name: "", kind: "store" })}>Add location</CustomButton>
                        </HStack>
                      )}
                    </HStack>
                    <Table size="sm">
                      <Thead><Tr>{["Code", "Name", "Kind", "State", ""].map((h) => <Th key={h}>{h}</Th>)}</Tr></Thead>
                      <Tbody>
                        {p.storageLocations.map((l) => (
                          <Tr key={l._id}>
                            <Td>{l.code}</Td><Td>{l.name}</Td><Td>{kindLabel[l.kind] || l.kind}</Td><Td><StatusBadge status={l.status} /></Td>
                            <Td>
                              {mayChange && (
                                <HStack justify="flex-end">
                                  <CustomButton variant="outline" style={small} onClick={() => setForm({ type: "location", id: l._id, title: `Change ${l.name}`, name: l.name })}>Change</CustomButton>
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
                {form.type === "location" && !form.id && (
                  <FormControl>
                    <CustomFormLabel>Kind</CustomFormLabel>
                    <CustomSelect value={form.kind} onChange={(e) => set("kind", e.target.value)}>
                      {KINDS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                    </CustomSelect>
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
