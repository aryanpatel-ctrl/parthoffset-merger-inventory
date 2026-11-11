import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Badge, Checkbox, FormControl, HStack, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay,
  SimpleGrid, Table, Tbody, Td, Text, Th, Thead, Tr, VStack,
} from "@chakra-ui/react";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import { CustomButton, CustomFormLabel } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";

const PATH = "/inventory/shifts";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };

/** A plant's shifts: a name and the time it starts and ends. One that ends before it starts runs past midnight */
export default function Shifts() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const mayAdd = hasPermission("shift_create");
  const mayChange = hasPermission("shift_update");
  const [rows, setRows] = useState([]);
  const [all, setAll] = useState(false);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiClient.get(all ? `${PATH}?status=all` : PATH);
      setRows(res.data);
    } catch (err) {
      showError("Error", err.response?.data?.message || err.message || "Could not load the shifts");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all]);

  useEffect(() => { load(); }, [load]);

  const send = async (action, words) => {
    setSaving(true);
    try {
      await action();
      showSuccess("Saved", words);
      setForm(null);
      await load();
    } catch (err) {
      showError("Not saved", err.response?.data?.message || err.message || "Could not save the shift");
    } finally {
      setSaving(false);
    }
  };
  const save = () => {
    const { id, ...v } = form;
    return send(() => (id ? apiClient.put(`${PATH}/${id}`, v) : apiClient.post(PATH, v)), `Shift ${form.name} saved`);
  };
  const setStatus = (r, status) => send(() => apiClient.post(`${PATH}/${r._id}/status`, { status }), `${r.name} ${status ? "is active" : "is inactive"}`);

  return (
    <>
      <Helmet><title>Shifts | Parthoffset</title></Helmet>
      <FormLayout>
        <SectionLayout>
          <VStack w="100%" alignItems="flex-start" spacing={3}>
            <Text fontSize="sm" color="gray.600">A shift that ends before it starts runs past midnight, and its entries take the day it started.</Text>
            <HStack w="100%" justify="space-between">
              <Checkbox size="sm" isChecked={all} onChange={(e) => setAll(e.target.checked)}>Show inactive</Checkbox>
              {mayAdd && <CustomButton style={main} onClick={() => setForm({ name: "", startsAt: "", endsAt: "" })}>Add shift</CustomButton>}
            </HStack>
            <Table size="sm">
              <Thead><Tr>{["Name", "Plant", "Starts", "Ends", "State", ""].map((h) => <Th key={h}>{h}</Th>)}</Tr></Thead>
              <Tbody>
                {rows.map((r) => (
                  <Tr key={r._id}>
                    <Td>{r.name}</Td><Td>{r.plantName}</Td><Td>{r.startsAt}</Td><Td>{r.endsAt}</Td>
                    <Td><Badge colorScheme={r.status === 1 ? "green" : "gray"}>{r.status === 1 ? "Active" : "Inactive"}</Badge></Td>
                    <Td>
                      {mayChange && (
                        <HStack justify="flex-end">
                          <CustomButton variant="outline" style={small} onClick={() => setForm({ id: r._id, name: r.name, startsAt: r.startsAt, endsAt: r.endsAt })}>Change</CustomButton>
                          <CustomButton variant="outline" style={small} onClick={() => setStatus(r, r.status === 1 ? 0 : 1)}>{r.status === 1 ? "Deactivate" : "Activate"}</CustomButton>
                        </HStack>
                      )}
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
            {!rows.length && <Text fontSize="sm" color="gray.500">No shifts here.</Text>}
          </VStack>
        </SectionLayout>
      </FormLayout>

      <Modal isOpen={!!form} onClose={() => setForm(null)}>
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? `Change ${form.name}` : "Add shift"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={1} spacing={3}>
                <FormControl><CustomFormLabel>Name</CustomFormLabel><Input size="sm" aria-label="Name" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} /></FormControl>
                <FormControl><CustomFormLabel>Starts</CustomFormLabel><Input size="sm" type="time" aria-label="Starts" value={form.startsAt} onChange={(e) => setForm((f) => ({ ...f, startsAt: e.target.value }))} /></FormControl>
                <FormControl><CustomFormLabel>Ends</CustomFormLabel><Input size="sm" type="time" aria-label="Ends" value={form.endsAt} onChange={(e) => setForm((f) => ({ ...f, endsAt: e.target.value }))} /></FormControl>
              </SimpleGrid>
            </ModalBody>
            <ModalFooter><CustomButton onClick={save} isLoading={saving} style={main}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
