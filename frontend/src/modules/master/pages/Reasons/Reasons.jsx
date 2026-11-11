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

const PATH = "/inventory/reasons";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };

/** The reasons an entry gives: per kind a code, its words, and whether the entry must add a note. The whole company's */
export default function Reasons() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const mayAdd = hasPermission("reason_create");
  const mayChange = hasPermission("reason_update");
  const [rows, setRows] = useState([]);
  const [kinds, setKinds] = useState([]);
  const [kind, setKind] = useState("");
  const [all, setAll] = useState(false);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const query = new URLSearchParams();
      if (all) query.set("status", "all");
      if (kind) query.set("kind", kind);
      const res = await apiClient.get(`${PATH}?${query}`);
      setRows(res.data);
    } catch (err) {
      showError("Error", err.message || "Could not load the reasons");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, kind]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    apiClient.get(`${PATH}/options`).then((res) => setKinds(res.data.kinds)).catch((err) => showError("Error", err.message || "Could not load the reason kinds"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const send = async (action, words) => {
    setSaving(true);
    try {
      const res = await action();
      showSuccess("Saved", words(res.data));
      setForm(null);
      await load();
    } catch (err) {
      showError("Not saved", err.message || "Could not save the reason");
    } finally {
      setSaving(false);
    }
  };
  const save = () => {
    const { id, was, ...v } = form;
    if (!id) return send(() => apiClient.post(PATH, v), (r) => `Reason ${r.code} saved`);
    // Nothing changed: nothing to save, and no word of a save
    if (v.label.trim() === was.label && v.needsNote === was.needsNote) return setForm(null);
    return send(() => apiClient.put(`${PATH}/${id}`, { label: v.label, needsNote: v.needsNote }), (r) => `Reason ${r.code} saved`);
  };
  const setStatus = (r, status) => send(() => apiClient.post(`${PATH}/${r._id}/status`, { status }), (saved) => `${saved.code} ${saved.status ? "is active" : "is inactive"}`);

  return (
    <>
      <Helmet><title>Reasons | Parthoffset</title></Helmet>
      <FormLayout>
        <SectionLayout>
          <VStack w="100%" alignItems="flex-start" spacing={3}>
            <Text fontSize="sm" color="gray.600">A reason&apos;s kind and code stay once it is made, because entries keep them. To replace one, make a new reason and make the old one inactive.</Text>
            <HStack w="100%" justify="space-between">
              <HStack spacing={4}>
                <FormControl w="11rem">
                  <CustomSelect placeholder="All kinds" value={kind} onChange={(e) => setKind(e.target.value)}>
                    {kinds.map((k) => <option key={k.code} value={k.code}>{k.label}</option>)}
                  </CustomSelect>
                </FormControl>
                <Checkbox size="sm" isChecked={all} onChange={(e) => setAll(e.target.checked)}>Show inactive</Checkbox>
              </HStack>
              {mayAdd && <CustomButton style={main} onClick={() => setForm({ kind: "", code: "", label: "", needsNote: false })}>Add reason</CustomButton>}
            </HStack>
            <Table size="sm">
              <Thead><Tr>{["Kind", "Code", "Reason", "Note needed", "State", ""].map((h) => <Th key={h}>{h}</Th>)}</Tr></Thead>
              <Tbody>
                {rows.map((r) => (
                  <Tr key={r._id}>
                    <Td>{r.kindLabel}</Td><Td>{r.code}</Td><Td>{r.label}</Td><Td>{r.needsNote ? "Yes" : "No"}</Td>
                    <Td><Badge colorScheme={r.status === 1 ? "green" : "gray"}>{r.status === 1 ? "Active" : "Inactive"}</Badge></Td>
                    <Td>
                      {mayChange && (
                        <HStack justify="flex-end">
                          <CustomButton variant="outline" style={small} onClick={() => setForm({ id: r._id, kindLabel: r.kindLabel, code: r.code, label: r.label, needsNote: r.needsNote, was: r })}>Change</CustomButton>
                          <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => setStatus(r, r.status === 1 ? 0 : 1)}>{r.status === 1 ? "Deactivate" : "Activate"}</CustomButton>
                        </HStack>
                      )}
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
            {!rows.length && <Text fontSize="sm" color="gray.500">No reasons here.</Text>}
          </VStack>
        </SectionLayout>
      </FormLayout>

      <Modal isOpen={!!form} onClose={() => setForm(null)}>
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? `Change ${form.kindLabel} reason ${form.code}` : "Add reason"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={1} spacing={3}>
                {!form.id && (
                  <>
                    <FormControl>
                      <CustomFormLabel>Kind</CustomFormLabel>
                      <CustomSelect placeholder="Choose the kind" value={form.kind} onChange={(e) => set("kind", e.target.value)}>
                        {kinds.map((k) => <option key={k.code} value={k.code}>{k.label}</option>)}
                      </CustomSelect>
                    </FormControl>
                    <FormControl><CustomFormLabel>Code</CustomFormLabel><Input size="sm" aria-label="Code" value={form.code} onChange={(e) => set("code", e.target.value.toUpperCase())} /></FormControl>
                  </>
                )}
                <FormControl><CustomFormLabel>Reason</CustomFormLabel><Input size="sm" aria-label="Reason" value={form.label} onChange={(e) => set("label", e.target.value)} /></FormControl>
                <Checkbox size="sm" isChecked={form.needsNote} onChange={(e) => set("needsNote", e.target.checked)}>The entry must add a note</Checkbox>
              </SimpleGrid>
            </ModalBody>
            <ModalFooter><CustomButton onClick={save} isLoading={saving} style={main}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
