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
import downloadFile from "../../../manufacturing/components/downloadFile";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import { mergeById } from "../../../../hooks/useRemoteSearch";
import { itemLabel, refusal, shown, today, useItemPicker } from "./materialRuleShared";

const PATH = "/inventory/material-rules";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
const blank = () => ({ operation: "", processOptionId: "", itemId: "", basis: "", quantity: "", ratePer: "1", uom: "", wastePct: "", effectiveFrom: today(), notes: "" });
/** A rule's form: what it is stays, only its figures change */
const formOf = (r) => ({
  id: r._id, approved: r.approvalStatus === "approved", title: `${r.operationLabel}${r.optionName ? ` (${r.optionName})` : ""}: ${r.itemName}`,
  basis: r.basis, quantity: shown(r.quantity), ratePer: String(r.ratePer ?? 1), uom: r.uom, wastePct: shown(r.wastePct), notes: r.notes || "", effectiveFrom: r.effectiveFrom < today() ? today() : r.effectiveFrom,
});
const ended = (r) => !!r.effectiveTo && r.effectiveTo < today();

/**
 * What an operation, or one of its options, uses and how much. A rule starts as a draft and only an approved one is read
 * for a job. Changing an approved rule's figures saves a new draft: the rule in force keeps running until that is approved
 */
export default function MaterialRules() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const mayAdd = hasPermission("materialRule_create");
  const mayChange = hasPermission("materialRule_update");
  const mayApprove = hasPermission("materialRule_approve");
  const [rows, setRows] = useState([]);
  const [options, setOptions] = useState({ operations: [], bases: [], items: [], options: [] });
  const [operation, setOperation] = useState("");
  const [search, setSearch] = useState("");
  const [history, setHistory] = useState(false);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const { foundItems, searchItems } = useItemPicker(PATH);

  const load = useCallback(async () => {
    try {
      const query = new URLSearchParams({ ...(operation ? { operation } : {}), ...(search.trim() ? { search: search.trim() } : {}), ...(history ? { status: "all" } : {}) }).toString();
      const res = await apiClient.get(`${PATH}${query ? `?${query}` : ""}`);
      setRows(res.data);
    } catch (err) {
      showError("Error", refusal(err, "Could not load the material rules"));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [operation, search, history]);

  useEffect(() => {
    const wait = setTimeout(load, 250);
    return () => clearTimeout(wait);
  }, [load]);
  useEffect(() => {
    apiClient.get(`${PATH}/options`).then((res) => setOptions(res.data)).catch((err) => showError("Error", refusal(err, "Could not load the lists")));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const items = mergeById(options.items, foundItems);
  const send = async (action, words) => {
    setSaving(true);
    try {
      const res = await action();
      showSuccess("Saved", typeof words === "function" ? words(res.data) : words);
      setForm(null);
      await load();
    } catch (err) {
      showError("Not saved", refusal(err, "Could not save the rule"));
    } finally {
      setSaving(false);
    }
  };
  const save = () => {
    if (!form.basis) return showError("Not saved", "Choose what the quantity is per");
    const figures = { basis: form.basis, quantity: form.quantity, ratePer: form.ratePer, uom: form.uom, wastePct: form.wastePct, notes: form.notes, effectiveFrom: form.effectiveFrom };
    if (form.id) {
      return send(() => apiClient.put(`${PATH}/${form.id}`, figures), (saved) => (saved._id === form.id ? "Material rule saved" : "Saved as a new draft. The rule in force keeps running until it is approved"));
    }
    return send(() => apiClient.post(PATH, { ...figures, operation: form.operation || undefined, processOptionId: form.processOptionId || null, itemId: form.itemId || undefined }), "Material rule saved");
  };
  const approve = (r) => send(() => apiClient.post(`${PATH}/${r._id}/approve`, {}), `${r.itemName}: rule approved`);
  const setStatus = (r, status) => send(() => apiClient.post(`${PATH}/${r._id}/status`, { status }), `${r.itemName}: rule ${status ? "is active" : "is inactive"}`);
  const download = async () => {
    try {
      await downloadFile(`${PATH}/export`, "MaterialRules.xlsx");
    } catch (err) {
      showError("Error", refusal(err, "Could not download the file"));
    }
  };

  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const chooseItem = (itemId) => setForm((f) => ({ ...f, itemId, uom: items.find((i) => i._id === itemId)?.uom || f.uom }));
  const optionKind = options.operations.find((o) => o.code === form?.operation)?.optionKind;

  return (
    <>
      <Helmet><title>Material Rules | Parthoffset</title></Helmet>
      <FormLayout>
        <SectionLayout>
          <VStack w="100%" alignItems="flex-start" spacing={3}>
            <Text fontSize="sm" color="gray.600">
              What an operation, or one of its options, uses and how much. A job reads only an approved rule. A draft does nothing until it is approved.
            </Text>
            <HStack w="100%" justify="space-between">
              <HStack>
                <Box w="12rem" flexShrink={0} data-testid="operation-filter">
                  <CustomSelect placeholder="All operations" value={operation} onChange={(e) => setOperation(e.target.value)}>
                    {options.operations.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
                  </CustomSelect>
                </Box>
                <Input size="sm" maxW="20rem" placeholder="Search material" aria-label="Search rules" value={search} onChange={(e) => setSearch(e.target.value)} />
                <Checkbox size="sm" whiteSpace="nowrap" flexShrink={0} isChecked={history} onChange={(e) => setHistory(e.target.checked)}>Show history</Checkbox>
              </HStack>
              <HStack>
                <CustomButton variant="outline" onClick={download} style={main}>Download Excel</CustomButton>
                {mayAdd && <CustomButton onClick={() => setForm(blank())} style={main}>Add rule</CustomButton>}
              </HStack>
            </HStack>
            <Box w="100%" overflowX="auto">
              <Table size="sm">
                <Thead><Tr>{["Operation", "Option", "Material", "Quantity", "Basis", "Waste %", "From", "To", "State", ""].map((h) => <Th key={h}>{h}</Th>)}</Tr></Thead>
                <Tbody>
                  {rows.map((r) => {
                    const live = r.status === 1 && !ended(r);
                    return (
                      <Tr key={r._id}>
                        <Td>{r.operationLabel}</Td>
                        <Td>{r.optionName || ""}</Td>
                        <Td>{r.itemName}</Td>
                        <Td>{`${r.quantity} ${r.uom}`}</Td>
                        <Td>{r.ratePer === 1000 ? `${r.basisLabel}, for each 1,000` : r.basisLabel}</Td>
                        <Td>{r.wastePct === null ? "" : `${r.wastePct}%`}</Td>
                        <Td>{r.effectiveFrom}</Td>
                        <Td>{r.effectiveTo || ""}</Td>
                        <Td>
                          <HStack spacing={1}>
                            <Badge colorScheme={r.approvalStatus === "approved" ? "green" : "yellow"}>{r.approvalStatus === "approved" ? "Approved" : "Draft"}</Badge>
                            {r.status !== 1 && <Badge colorScheme="gray">Inactive</Badge>}
                            {r.status === 1 && ended(r) && <Badge colorScheme="gray">Ended</Badge>}
                          </HStack>
                        </Td>
                        <Td>
                          <HStack justify="flex-end">
                            {mayChange && live && <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => setForm(formOf(r))}>Change</CustomButton>}
                            {mayApprove && live && r.approvalStatus === "draft" && <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => approve(r)}>Approve</CustomButton>}
                            {mayChange && live && <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => setStatus(r, 0)}>Deactivate</CustomButton>}
                            {mayChange && r.status !== 1 && <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => setStatus(r, 1)}>Activate</CustomButton>}
                          </HStack>
                        </Td>
                      </Tr>
                    );
                  })}
                </Tbody>
              </Table>
              {!rows.length && <Text fontSize="sm" color="gray.500" py={3}>No material rules here.</Text>}
            </Box>
          </VStack>
        </SectionLayout>
      </FormLayout>

      <Modal isOpen={!!form} onClose={() => setForm(null)} size="2xl">
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? `Change ${form.title}` : "Add material rule"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <VStack alignItems="flex-start" spacing={3}>
                <SimpleGrid w="100%" columns={{ base: 1, md: 2 }} spacing={3}>
                  {!form.id && (
                    <>
                      <FormControl data-testid="rule-operation">
                        <CustomFormLabel>Operation</CustomFormLabel>
                        <CustomSelect placeholder="Choose the operation" value={form.operation} onChange={(e) => setForm((f) => ({ ...f, operation: e.target.value, processOptionId: "" }))}>
                          {options.operations.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
                        </CustomSelect>
                      </FormControl>
                      {optionKind && (
                        <FormControl data-testid="rule-option">
                          <CustomFormLabel>Option</CustomFormLabel>
                          <CustomSelect placeholder="The whole operation" value={form.processOptionId} onChange={(e) => set("processOptionId", e.target.value)}>
                            {options.options.filter((o) => o.kind === optionKind).map((o) => <option key={o._id} value={o._id}>{o.name}</option>)}
                          </CustomSelect>
                        </FormControl>
                      )}
                      <FormControl data-testid="rule-item">
                        <CustomFormLabel>Material</CustomFormLabel>
                        <CustomSelect isSearchable onSearch={searchItems} placeholder="Search material" value={form.itemId} onChange={(e) => chooseItem(e.target.value)}>
                          {items.map((i) => <option key={i._id} value={i._id}>{itemLabel(i)}</option>)}
                        </CustomSelect>
                      </FormControl>
                    </>
                  )}
                  <FormControl data-testid="rule-basis">
                    <CustomFormLabel>Quantity is</CustomFormLabel>
                    <CustomSelect placeholder="Choose the basis" value={form.basis} onChange={(e) => setForm((f) => ({ ...f, basis: e.target.value, ratePer: ["per_plate", "fixed_setup"].includes(e.target.value) ? "1" : f.ratePer }))}>
                      {options.bases.map((b) => <option key={b.code} value={b.code}>{b.label}</option>)}
                    </CustomSelect>
                  </FormControl>
                  {!["per_plate", "fixed_setup"].includes(form.basis) && (
                    <FormControl data-testid="rule-per">
                      <CustomFormLabel>The quantity is for</CustomFormLabel>
                      <CustomSelect value={form.ratePer} onChange={(e) => set("ratePer", e.target.value)}>
                        <option value="1">Each</option>
                        <option value="1000">Each 1,000</option>
                      </CustomSelect>
                    </FormControl>
                  )}
                  <FormControl>
                    <CustomFormLabel>Quantity</CustomFormLabel>
                    <Input size="sm" type="number" min="0" aria-label="Quantity" value={form.quantity} onChange={(e) => set("quantity", e.target.value)} />
                  </FormControl>
                  <FormControl>
                    <CustomFormLabel>Unit</CustomFormLabel>
                    <Input size="sm" aria-label="Unit" value={form.uom} onChange={(e) => set("uom", e.target.value)} />
                  </FormControl>
                  <FormControl>
                    <CustomFormLabel>Waste %</CustomFormLabel>
                    <Input size="sm" type="number" min="0" max="100" aria-label="Waste %" value={form.wastePct} onChange={(e) => set("wastePct", e.target.value)} />
                  </FormControl>
                  <FormControl>
                    <CustomFormLabel>Start date</CustomFormLabel>
                    <Input size="sm" type="date" min={today()} aria-label="Start date" value={form.effectiveFrom} onChange={(e) => set("effectiveFrom", e.target.value)} />
                  </FormControl>
                  <FormControl>
                    <CustomFormLabel>Notes</CustomFormLabel>
                    <Input size="sm" aria-label="Notes" value={form.notes} onChange={(e) => set("notes", e.target.value)} />
                  </FormControl>
                </SimpleGrid>
                {form.approved
                  ? <Text fontSize="xs" color="gray.600">This rule is approved and in force. Changing its figures saves a new draft: this rule keeps running until that draft is approved. A change to the notes alone is saved on this rule.</Text>
                  : <Text fontSize="xs" color="gray.600">A rule is saved as a draft. No job reads it until it is approved.</Text>}
              </VStack>
            </ModalBody>
            <ModalFooter><CustomButton onClick={save} isLoading={saving} style={main}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
