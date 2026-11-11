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

const PATH = "/inventory/approval-rules";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const stepButton = { ...small, flexShrink: 0, padding: "0 0.5rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
const NO_STEP = { label: "", permission: "" };
const rupees = (v) => `₹${Number(v).toLocaleString("en-IN")}`;
const bandOf = ({ minAmount: min, maxAmount: max }) => {
  if (min === null && max === null) return "Any amount";
  if (max === null) return `${rupees(min)} and above`;
  return min === null ? `Below ${rupees(max)}` : `${rupees(min)} to below ${rupees(max)}`;
};
const moved = (list, i, by) => {
  const out = [...list];
  [out[i], out[i + by]] = [out[i + by], out[i]];
  return out;
};

/** Who approves what: for a document type, its company or plant and an amount band, the ordered steps and the right that decides each */
export default function ApprovalRules() {
  const { showSuccess, showError } = useCustomToast();
  const [rows, setRows] = useState([]);
  const [options, setOptions] = useState({ documentTypes: [], rights: [], companies: [], plants: [] });
  const [all, setAll] = useState(false);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiClient.get(all ? `${PATH}?status=all` : PATH);
      setRows(res.data);
    } catch (err) {
      showError("Error", err.response?.data?.message || err.message || "Could not load the approval rules");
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
      showError("Not saved", err.response?.data?.message || err.message || "Could not save the rule");
    } finally {
      setSaving(false);
    }
  };
  const save = () => {
    const { id, ...v } = form;
    const body = { ...v, companyId: v.companyId || null, plantId: v.plantId || null };
    return send(() => (id ? apiClient.put(`${PATH}/${id}`, body) : apiClient.post(PATH, body)), `Rule ${form.name} saved`);
  };
  const setStatus = (r, status) => send(() => apiClient.post(`${PATH}/${r._id}/status`, { status }), `${r.name} ${status ? "is active" : "is inactive"}`);

  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const setStep = (i, key, value) => setForm((f) => ({ ...f, steps: f.steps.map((s, n) => (n === i ? { ...s, [key]: value } : s)) }));
  const rightName = (key) => options.rights.find((r) => r.key === key)?.label || key;
  const usual = options.documentTypes.find((d) => d.type === form?.docType)?.defaultSteps;

  return (
    <>
      <Helmet><title>Approval Rules | Parthoffset</title></Helmet>
      <FormLayout>
        <SectionLayout>
          <VStack w="100%" alignItems="flex-start" spacing={3}>
            <Text fontSize="sm" color="gray.600">
              The most specific active rule wins: a plant&apos;s before a company&apos;s before one for all, then the narrower amount band. With none, a document takes its usual approval.
              A change reaches documents submitted after it: an approval already started keeps its steps. A document sent with no amount (an MR) takes only a rule with no amount band, and an MR takes one step. On screen, a step is decided only by someone who holds its right and also the document's own approve right.
            </Text>
            <HStack w="100%" justify="space-between">
              <Checkbox size="sm" isChecked={all} onChange={(e) => setAll(e.target.checked)}>Show inactive</Checkbox>
              <CustomButton style={main} onClick={() => setForm({ docType: "", name: "", companyId: "", plantId: "", minAmount: "", maxAmount: "", steps: [NO_STEP] })}>Add rule</CustomButton>
            </HStack>
            <Table size="sm">
              <Thead><Tr>{["Document", "Name", "Applies to", "Amount", "Steps", "State", ""].map((h) => <Th key={h}>{h}</Th>)}</Tr></Thead>
              <Tbody>
                {rows.map((r) => (
                  <Tr key={r._id}>
                    <Td>{r.docTypeLabel}</Td><Td>{r.name}</Td><Td>{r.plantName || r.companyName || "All"}</Td><Td>{bandOf(r)}</Td>
                    <Td>{r.steps.length ? r.steps.map((s, i) => <Text key={i} fontSize="xs">{i + 1}. {s.label}: {rightName(s.permission)}</Text>) : "None: approved at once"}</Td>
                    <Td><Badge colorScheme={r.status === 1 ? "green" : "gray"}>{r.status === 1 ? "Active" : "Inactive"}</Badge></Td>
                    <Td>
                      <HStack justify="flex-end">
                        <CustomButton variant="outline" style={small} onClick={() => setForm({ id: r._id, docType: r.docType, name: r.name, companyId: r.companyId || "", plantId: r.plantId || "", minAmount: r.minAmount ?? "", maxAmount: r.maxAmount ?? "", steps: r.steps })}>Change</CustomButton>
                        <CustomButton variant="outline" style={small} onClick={() => setStatus(r, r.status === 1 ? 0 : 1)}>{r.status === 1 ? "Deactivate" : "Activate"}</CustomButton>
                      </HStack>
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
            {!rows.length && <Text fontSize="sm" color="gray.500">No approval rules here: documents take their usual approval.</Text>}
          </VStack>
        </SectionLayout>
      </FormLayout>

      <Modal isOpen={!!form} onClose={() => setForm(null)} size="3xl">
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? `Change ${form.name}` : "Add rule"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={2} spacing={3}>
                <FormControl>
                  <CustomFormLabel>Document</CustomFormLabel>
                  <CustomSelect value={form.docType} placeholder="Choose the document" isDisabled={!!form.id} onChange={(e) => set("docType", e.target.value)}>
                    {options.documentTypes.map((d) => <option key={d.type} value={d.type}>{d.label}</option>)}
                  </CustomSelect>
                </FormControl>
                <FormControl><CustomFormLabel>Name</CustomFormLabel><Input size="sm" aria-label="Name" value={form.name} onChange={(e) => set("name", e.target.value)} /></FormControl>
                <FormControl>
                  <CustomFormLabel>Company</CustomFormLabel>
                  <CustomSelect
                    value={form.companyId}
                    onChange={(e) => {
                      const companyId = e.target.value;
                      setForm((f) => ({ ...f, companyId, plantId: options.plants.some((p) => p._id === f.plantId && (!companyId || p.companyId === companyId)) ? f.plantId : "" }));
                    }}
                  >
                    <option value="">All companies</option>
                    {options.companies.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}
                  </CustomSelect>
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Plant</CustomFormLabel>
                  <CustomSelect value={form.plantId} onChange={(e) => set("plantId", e.target.value)}>
                    <option value="">All plants</option>
                    {options.plants.filter((p) => !form.companyId || p.companyId === form.companyId).map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
                  </CustomSelect>
                </FormControl>
                <FormControl><CustomFormLabel>Amount from (₹)</CustomFormLabel><Input size="sm" type="number" aria-label="Amount from" value={form.minAmount} onChange={(e) => set("minAmount", e.target.value)} /></FormControl>
                <FormControl><CustomFormLabel>Below (₹)</CustomFormLabel><Input size="sm" type="number" aria-label="Below" value={form.maxAmount} onChange={(e) => set("maxAmount", e.target.value)} /></FormControl>
              </SimpleGrid>
              {usual && <Text mt={2} fontSize="xs" color="gray.600">With no rule, this document takes: {usual.length ? usual.map((s) => s.label).join(", then ") : "no step, approved at once"}.</Text>}
              <VStack mt={3} alignItems="stretch" spacing={2}>
                <CustomFormLabel>Steps, in order</CustomFormLabel>
                {form.steps.map((s, i) => (
                  <HStack key={i} data-testid={`step-${i + 1}`}>
                    <Text fontSize="xs" w="1rem">{i + 1}</Text>
                    <Input size="sm" w="14rem" aria-label={`Step ${i + 1} label`} placeholder="What this step is" value={s.label} onChange={(e) => setStep(i, "label", e.target.value)} />
                    <CustomSelect value={s.permission} placeholder="Who decides: choose a right" isSearchable onChange={(e) => setStep(i, "permission", e.target.value)}>
                      {options.rights.map((r) => <option key={r.key} value={r.key}>{`${r.module}: ${r.label}`}</option>)}
                    </CustomSelect>
                    <CustomButton variant="outline" style={stepButton} isDisabled={i === 0} onClick={() => set("steps", moved(form.steps, i, -1))}>Up</CustomButton>
                    <CustomButton variant="outline" style={stepButton} isDisabled={i === form.steps.length - 1} onClick={() => set("steps", moved(form.steps, i, 1))}>Down</CustomButton>
                    <CustomButton variant="outline" style={stepButton} onClick={() => set("steps", form.steps.filter((_, n) => n !== i))}>Remove</CustomButton>
                  </HStack>
                ))}
                <HStack><CustomButton variant="outline" style={small} onClick={() => set("steps", [...form.steps, NO_STEP])}>Add step</CustomButton></HStack>
              </VStack>
            </ModalBody>
            <ModalFooter><CustomButton onClick={save} isLoading={saving} style={main}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
