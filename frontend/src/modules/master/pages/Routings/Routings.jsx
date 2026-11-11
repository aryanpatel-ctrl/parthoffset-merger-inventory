import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Badge, Box, Checkbox, FormControl, HStack, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay,
  SimpleGrid, Table, Tbody, Td, Text, Th, Thead, Tr, VStack,
} from "@chakra-ui/react";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import { CustomButton, CustomFormLabel, CustomSelect } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";

const PATH = "/inventory/routings";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const stepButton = { ...small, flexShrink: 0, padding: "0 0.5rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
const REQUIRED = "Required";
const WHEN_ASKED = "When the SOB asks";
const forOf = (r) => (r.productName ? `${r.productName} (${r.categoryName})` : r.categoryName);
const moved = (list, i, by) => {
  const out = [...list];
  [out[i], out[i + by]] = [out[i + by], out[i]];
  return out;
};
/** A step to save: what the form changes, and any work centre the routing already had */
const stepOf = (s) => ({ operation: s.operation, required: s.required, workCentreId: s.workCentreId || null, mayRunOutside: !!s.mayRunOutside });

/**
 * Which operations a category's or product's jobs run through, when they differ from the plant's standard routing, in
 * what order and whether each is required or only when the SOB asks. The standard routing is only shown here: what runs
 * each process and where is the Process Master's
 */
export default function Routings() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const mayAdd = hasPermission("routing_create");
  const mayChange = hasPermission("routing_update");
  const [rows, setRows] = useState([]);
  const [options, setOptions] = useState({ plants: [], mainPlantId: null, operations: [], categories: [] });
  const [products, setProducts] = useState([]);
  const [all, setAll] = useState(false);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiClient.get(all ? `${PATH}?status=all` : PATH);
      setRows(res.data);
    } catch (err) {
      showError("Error", err.response?.data?.message || err.message || "Could not load the routings");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    apiClient.get(`${PATH}/options`).then((res) => setOptions(res.data)).catch((err) => showError("Error", err.response?.data?.message || err.message || "Could not load the lists"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const send = async (action, words) => {
    setSaving(true);
    try {
      await action();
      showSuccess("Saved", words);
      setForm(null);
      await load();
    } catch (err) {
      showError("Not saved", err.response?.data?.message || err.message || "Could not save the routing");
    } finally {
      setSaving(false);
    }
  };
  const save = () => {
    const steps = form.steps.map(stepOf);
    if (form.id) return send(() => apiClient.put(`${PATH}/${form.id}`, { steps }), `Routing of ${form.title} saved`);
    const body = { plantId: form.plantId || null, categoryId: form.categoryId || null, productId: form.productId || null, steps };
    return send(() => apiClient.post(PATH, body), "Routing saved");
  };
  const setStatus = (r, status) => send(() => apiClient.post(`${PATH}/${r._id}/status`, { status }), `Routing of ${forOf(r)} ${status ? "is active" : "is inactive"}`);

  const standards = rows.filter((r) => r.standard && r.status === 1);
  const overrides = rows.filter((r) => !r.standard);
  /** A new override starts from its plant's standard steps: the operations and when they run, never where */
  const standardSteps = (plantId) => (standards.find((r) => r.plantId === plantId)?.steps || []).map((s) => ({ operation: s.operation, required: s.required }));

  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const setStep = (i, value) => setForm((f) => ({ ...f, steps: f.steps.map((s, n) => (n === i ? { ...s, ...value } : s)) }));
  const chooseCategory = async (categoryId) => {
    setForm((f) => ({ ...f, categoryId, productId: "" }));
    setProducts([]);
    if (!categoryId) return;
    try {
      setProducts((await apiClient.get(`${PATH}/products?categoryId=${categoryId}`)).data);
    } catch (err) {
      showError("Error", err.response?.data?.message || err.message || "Could not load the products");
    }
  };

  return (
    <>
      <Helmet><title>Routings | Parthoffset</title></Helmet>
      <FormLayout>
        <SectionLayout>
          <VStack w="100%" alignItems="flex-start" spacing={4}>
            <Text fontSize="sm" color="gray.600">
              A job takes its product&apos;s routing, else its category&apos;s, else the plant&apos;s standard one. An operation its SOB asks that the routing lacks stops the job&apos;s release.
              Which machine or job worker runs a process, and where it normally runs, is set in the Process Master.
            </Text>
            {standards.map((r) => (
              <Box key={r._id} w="100%" data-testid="standard-routing">
                <Text fontSize="sm" fontWeight="semibold">Standard routing: {r.plantName}</Text>
                <Table size="sm">
                  <Thead><Tr>{["#", "Operation", "Runs"].map((h) => <Th key={h}>{h}</Th>)}</Tr></Thead>
                  <Tbody>{r.steps.map((s) => <Tr key={s.seq}><Td>{s.seq}</Td><Td>{s.label}</Td><Td>{s.required ? REQUIRED : WHEN_ASKED}</Td></Tr>)}</Tbody>
                </Table>
              </Box>
            ))}
            {!standards.length && <Text fontSize="sm" color="gray.500">No standard routing yet: saving a process in the Process Master makes it.</Text>}

            <Text fontSize="sm" fontWeight="semibold">Category and product routings</Text>
            <HStack w="100%" justify="space-between">
              <Checkbox size="sm" isChecked={all} onChange={(e) => setAll(e.target.checked)}>Show inactive</Checkbox>
              {mayAdd && (
                <CustomButton style={main} onClick={() => { setProducts([]); setForm({ plantId: options.mainPlantId || "", categoryId: "", productId: "", steps: standardSteps(options.mainPlantId) }); }}>Add routing</CustomButton>
              )}
            </HStack>
            <Table size="sm">
              <Thead><Tr>{["For", "Plant", "Operations", "State", ""].map((h) => <Th key={h}>{h}</Th>)}</Tr></Thead>
              <Tbody>
                {overrides.map((r) => (
                  <Tr key={r._id}>
                    <Td>{forOf(r)}</Td><Td>{r.plantName}</Td>
                    <Td>{r.steps.map((s) => (s.required ? s.label : `${s.label} (if asked)`)).join(", ")}</Td>
                    <Td><Badge colorScheme={r.status === 1 ? "green" : "gray"}>{r.status === 1 ? "Active" : "Inactive"}</Badge></Td>
                    <Td>
                      {mayChange && (
                        <HStack justify="flex-end">
                          <CustomButton variant="outline" style={small} onClick={() => setForm({ id: r._id, title: forOf(r), steps: r.steps })}>Change</CustomButton>
                          <CustomButton variant="outline" style={small} onClick={() => setStatus(r, r.status === 1 ? 0 : 1)}>{r.status === 1 ? "Deactivate" : "Activate"}</CustomButton>
                        </HStack>
                      )}
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
            {!overrides.length && <Text fontSize="sm" color="gray.500">No category or product has its own routing here.</Text>}
          </VStack>
        </SectionLayout>
      </FormLayout>

      <Modal isOpen={!!form} onClose={() => setForm(null)} size="3xl" scrollBehavior="inside">
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? `Change routing of ${form.title}` : "Add routing"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              {!form.id && (
                <SimpleGrid columns={options.plants.length > 1 ? 3 : 2} spacing={3} mb={3}>
                  {options.plants.length > 1 && (
                    <FormControl>
                      <CustomFormLabel>Plant</CustomFormLabel>
                      <CustomSelect value={form.plantId} onChange={(e) => setForm((f) => ({ ...f, plantId: e.target.value, steps: standardSteps(e.target.value) }))}>
                        {options.plants.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
                      </CustomSelect>
                    </FormControl>
                  )}
                  <FormControl>
                    <CustomFormLabel>Category</CustomFormLabel>
                    <CustomSelect value={form.categoryId} placeholder="Choose the category" isSearchable onChange={(e) => chooseCategory(e.target.value)}>
                      {options.categories.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}
                    </CustomSelect>
                  </FormControl>
                  <FormControl>
                    <CustomFormLabel>Product</CustomFormLabel>
                    <CustomSelect value={form.productId} isSearchable isDisabled={!form.categoryId} onChange={(e) => set("productId", e.target.value)}>
                      <option value="">The whole category</option>
                      {products.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
                    </CustomSelect>
                  </FormControl>
                </SimpleGrid>
              )}
              <VStack alignItems="stretch" spacing={2}>
                <CustomFormLabel>Operations, in order</CustomFormLabel>
                {form.steps.map((s, i) => (
                  <HStack key={i} data-testid={`step-${i + 1}`}>
                    <Text fontSize="xs" w="1rem">{i + 1}</Text>
                    <Box w="12rem" flexShrink={0}>
                      <CustomSelect value={s.operation} placeholder="Choose the operation" onChange={(e) => setStep(i, { operation: e.target.value })}>
                        {options.operations.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
                      </CustomSelect>
                    </Box>
                    <CustomButton variant="outline" style={{ ...stepButton, minWidth: "8rem" }} aria-label={`Step ${i + 1} runs`} onClick={() => setStep(i, { required: !s.required })}>{s.required ? REQUIRED : WHEN_ASKED}</CustomButton>
                    <CustomButton variant="outline" style={stepButton} isDisabled={i === 0} onClick={() => set("steps", moved(form.steps, i, -1))}>Up</CustomButton>
                    <CustomButton variant="outline" style={stepButton} isDisabled={i === form.steps.length - 1} onClick={() => set("steps", moved(form.steps, i, 1))}>Down</CustomButton>
                    <CustomButton variant="outline" style={stepButton} onClick={() => set("steps", form.steps.filter((_, n) => n !== i))}>Remove</CustomButton>
                    {s.operation && <Text fontSize="xs" color="gray.500" noOfLines={1}>Asked: {options.operations.find((o) => o.code === s.operation)?.askedWhen}</Text>}
                  </HStack>
                ))}
                <HStack><CustomButton variant="outline" style={small} onClick={() => set("steps", [...form.steps, { operation: "", required: false }])}>Add step</CustomButton></HStack>
              </VStack>
            </ModalBody>
            <ModalFooter><CustomButton onClick={save} isLoading={saving} style={main}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
