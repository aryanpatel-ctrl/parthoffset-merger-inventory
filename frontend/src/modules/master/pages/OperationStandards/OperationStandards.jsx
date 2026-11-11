import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import {
  FormControl, HStack, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay,
  SimpleGrid, Table, Tbody, Td, Text, Th, Thead, Tr, VStack,
} from "@chakra-ui/react";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import { CustomButton, CustomFormLabel, CustomSelect } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";

const PATH = "/inventory/operation-standards";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
const FIGURES = [
  ["speedPerHour", "Speed per hour"],
  ["makeReadyMinutes", "Make-ready minutes"],
  ["makeReadyWaste", "Make-ready waste"],
  ["runningWastePct", "Running waste %"],
];
const EVERY_PLANT = "every";
const EMPTY = { speedPerHour: "", makeReadyMinutes: "", makeReadyWaste: "", runningWastePct: "", source: "factory", notes: "" };
const sourceWord = (s) => (s === "estimate" ? "Estimate" : "Factory");
const valuesOf = (r) => ({
  ...Object.fromEntries(FIGURES.map(([key]) => [key, String(r[key] ?? "")])), source: r.source, notes: r.notes || "",
});
const scopeOf = (r) => r.plantId || EVERY_PLANT;

/**
 * An operation's standard figures, for every plant or one plant. A machine's own figure comes first, then its plant's,
 * then every plant's. Saving keeps all the figures on the form, so one already set is always shown before it is saved.
 */
export default function OperationStandards() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const mayChange = hasPermission("operationStandard_update");
  const [rows, setRows] = useState([]);
  const [options, setOptions] = useState({ operations: [], sources: [], plants: [] });
  const [plantId, setPlantId] = useState("");
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiClient.get(PATH);
      setRows(res.data);
    } catch (err) {
      showError("Error", err.message || "Could not load the standard values");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    apiClient.get(`${PATH}/options`).then((res) => setOptions(res.data)).catch((err) => showError("Error", err.message || "Could not load the operations and plants"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  /** The operation or plant chosen on a new row: if it has values already they come onto the form, so saving cannot lose them */
  const choose = (key, value) => setForm((f) => {
    const next = { ...f, [key]: value };
    const row = rows.find((r) => r.operation === next.operation && scopeOf(r) === next.scope);
    if (row) return { ...next, ...valuesOf(row), was: valuesOf(row) };
    return f.was ? { ...next, ...EMPTY, was: null } : next;
  });
  const openChange = (r) => setForm({ id: r._id, title: `${r.label}, ${r.plantName || "every plant"}`, operation: r.operation, scope: scopeOf(r), ...valuesOf(r), was: valuesOf(r) });
  const save = async () => {
    const { operation, scope, was } = form;
    const values = Object.fromEntries(Object.keys(EMPTY).map((k) => [k, form[k]]));
    // Nothing changed: nothing to save, and no word of a save
    if (was && Object.keys(was).every((k) => String(values[k]).trim() === was[k])) return setForm(null);
    setSaving(true);
    try {
      const res = await apiClient.post(PATH, { operation, plantId: scope === EVERY_PLANT ? null : scope, ...values });
      showSuccess("Saved", `${res.data.label} saved for ${res.data.plantName || "every plant"}`);
      setForm(null);
      await load();
    } catch (err) {
      showError("Not saved", err.message || "Could not save the standard values");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (r) => {
    try {
      await apiClient.post(`${PATH}/${r._id}/remove`, {});
      showSuccess("Removed", `${r.label} removed for ${r.plantName || "every plant"}`);
      await load();
    } catch (err) {
      showError("Not removed", err.message || "Could not remove the standard values");
    }
  };

  const shown = rows.filter((r) => !plantId || !r.plantId || r.plantId === plantId);

  return (
    <>
      <Helmet><title>Operation Standards | Parthoffset</title></Helmet>
      <FormLayout>
        <SectionLayout>
          <VStack w="100%" alignItems="flex-start" spacing={3}>
            <Text fontSize="sm" color="gray.600">A machine&apos;s own figure comes first, then its plant&apos;s here, then the figure for every plant. A figure left blank is not set at that level.</Text>
            <HStack w="100%" justify="space-between">
              <FormControl w="11rem">
                <CustomSelect placeholder="All plants" value={plantId} onChange={(e) => setPlantId(e.target.value)}>
                  {options.plants.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
                </CustomSelect>
              </FormControl>
              {mayChange && <CustomButton style={main} onClick={() => setForm({ operation: "", scope: EVERY_PLANT, ...EMPTY, was: null })}>Set values</CustomButton>}
            </HStack>
            <Table size="sm">
              <Thead><Tr>{["Operation", "Applies to", ...FIGURES.map(([, label]) => label), "Source", "Notes", ""].map((h) => <Th key={h}>{h}</Th>)}</Tr></Thead>
              <Tbody>
                {shown.map((r) => (
                  <Tr key={r._id}>
                    <Td>{r.label}</Td><Td>{r.plantName || "Every plant"}</Td>
                    <Td>{r.speedPerHour === null ? "-" : `${r.speedPerHour} ${r.speedUnit}`}</Td>
                    <Td>{r.makeReadyMinutes ?? "-"}</Td><Td>{r.makeReadyWaste ?? "-"}</Td><Td>{r.runningWastePct ?? "-"}</Td>
                    <Td>{sourceWord(r.source)}</Td><Td>{r.notes}</Td>
                    <Td>
                      {mayChange && (
                        <HStack justify="flex-end">
                          <CustomButton variant="outline" style={small} onClick={() => openChange(r)}>Change</CustomButton>
                          <CustomButton variant="outline" style={small} onClick={() => remove(r)}>Remove</CustomButton>
                        </HStack>
                      )}
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
            {!shown.length && <Text fontSize="sm" color="gray.500">No standard values here.</Text>}
          </VStack>
        </SectionLayout>
      </FormLayout>

      <Modal isOpen={!!form} onClose={() => setForm(null)}>
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? `Change ${form.title}` : "Set values"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={1} spacing={3}>
                {!form.id && (
                  <>
                    <FormControl>
                      <CustomFormLabel>Operation</CustomFormLabel>
                      <CustomSelect placeholder="Choose the operation" value={form.operation} onChange={(e) => choose("operation", e.target.value)}>
                        {options.operations.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
                      </CustomSelect>
                    </FormControl>
                    <FormControl>
                      <CustomFormLabel>Applies to</CustomFormLabel>
                      <CustomSelect value={form.scope} onChange={(e) => choose("scope", e.target.value)}>
                        <option value={EVERY_PLANT}>Every plant</option>
                        {options.plants.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
                      </CustomSelect>
                    </FormControl>
                    {form.was && <Text fontSize="sm" color="gray.600">This already has values, shown here. Saving changes them.</Text>}
                  </>
                )}
                {FIGURES.map(([key, label]) => (
                  <FormControl key={key}><CustomFormLabel>{label}</CustomFormLabel><Input size="sm" type="number" min="0" step="any" aria-label={label} value={form[key]} onChange={(e) => set(key, e.target.value)} /></FormControl>
                ))}
                <FormControl>
                  <CustomFormLabel>Source</CustomFormLabel>
                  <CustomSelect value={form.source} onChange={(e) => set("source", e.target.value)}>
                    {options.sources.map((s) => <option key={s} value={s}>{sourceWord(s)}</option>)}
                  </CustomSelect>
                </FormControl>
                <FormControl><CustomFormLabel>Notes</CustomFormLabel><Input size="sm" aria-label="Notes" value={form.notes} onChange={(e) => set("notes", e.target.value)} /></FormControl>
              </SimpleGrid>
            </ModalBody>
            <ModalFooter><CustomButton onClick={save} isLoading={saving} style={main}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
