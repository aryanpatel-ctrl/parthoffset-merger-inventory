import { useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Box, Checkbox, FormControl, HStack, IconButton, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, SimpleGrid, Spinner, Stack,
  Table, Tbody, Td, Text, Textarea, Th, Thead, Tr,
} from "@chakra-ui/react";
import { FiPlus, FiTrash2 } from "react-icons/fi";
import { useQueryClient } from "@tanstack/react-query";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { CustomButton, CustomFormLabel } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import { StatusBadge, StatusTabs } from "../../../manufacturing/components/JobSheetParts";
import CustomAlertDialog from "../../../../Admin/components/CustomAlertDialog";
import MasterHistory from "../../components/MasterHistory";
import { ITEM_MASTER_KEY } from "../../hooks/useItemMasterOptions";

const PATH = "/inventory/item-attributes";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };

const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["active", "inactive"] },
  active: { label: "Active", color: "#1BC5BD", statuses: ["active"] },
  inactive: { label: "Inactive", color: "#4A5568", statuses: ["inactive"] },
};
const stateOf = (r) => (r.disabled ? "inactive" : "active");
const BUILT_IN = { quality: "a paper's quality", mill: "a paper's mill", gsm: "a paper's GSM", size: "a paper's sheet size" };
const WORDS = { attributeName: "Attribute Name", numericValues: "Numeric Values", fromRange: "From Range", toRange: "To Range", increment: "Increment", value: "Attribute Value", merged: "Merged value", disabled: "Disabled" };
const num = (v) => (v === null || v === undefined ? "-" : String(Number(v)));

const Field = ({ label, children }) => (
  <Box>
    <Text fontSize="xs" color="gray.500" fontWeight="600">{label}</Text>
    <Text fontSize="sm">{children === 0 ? "0" : children || "-"}</Text>
  </Box>
);

/** One attribute, read only (the list's View): its range or values (each with the items that have it) and its history */
function ItemAttributeView({ id }) {
  const [row, setRow] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    setRow(null);
    setError(null);
    apiClient.get(`${PATH}/${id}`).then((res) => { if (live) setRow(res.data); }).catch((err) => { if (live) setError(err.response?.data?.message || err.message || "Could not open the attribute"); });
    return () => { live = false; };
  }, [id]);
  if (error) return <Text fontSize="sm" color="red.500">{error}</Text>;
  if (!row) return <Spinner size="sm" />;
  return (
    <Stack spacing={5} data-testid="item-attribute-view">
      <SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
        <Field label="Attribute Name">{row.attributeName}</Field>
        <Field label="Status">{row.disabled ? "Disabled" : "Enabled"}</Field>
        <Field label="Numeric Values">{row.numericValues ? "Yes" : "No"}</Field>
        <Field label="Built in">{row.paperField ? `Yes: ${BUILT_IN[row.paperField]}` : "No"}</Field>
        {row.numericValues && <Field label="From Range">{num(row.fromRange)}</Field>}
        {row.numericValues && <Field label="To Range">{num(row.toRange)}</Field>}
        {row.numericValues && <Field label="Increment">{num(row.increment)}</Field>}
        <Field label="Items">{row.items}</Field>
      </SimpleGrid>
      {!row.numericValues && (
        <Box>
          <Text fontSize="sm" fontWeight="600" mb={2}>Values</Text>
          <Table size="sm">
            <Thead><Tr><Th>No.</Th><Th>Attribute Value</Th><Th>Abbreviation</Th><Th isNumeric>Items</Th></Tr></Thead>
            <Tbody>
              {(row.attributeValues || []).map((v) => <Tr key={v._id}><Td>{v.lineNo}</Td><Td>{v.attributeValue}</Td><Td>{v.abbr}</Td><Td isNumeric>{v.items}</Td></Tr>)}
            </Tbody>
          </Table>
        </Box>
      )}
      <MasterHistory history={row.history} words={WORDS} />
    </Stack>
  );
}

/**
 * Master › Item Attribute (ERPNext: Item Attribute with its Item Attribute Values; report 2026-12-01): the attributes item
 * variants differ by. A paper's Paper Quality, Paper Mill, GSM (numeric) and Size are built in (renamed, never disabled);
 * a value is once however it is cased or spaced. The Job Sheet Preparation list: search, tabs, each row's View (values
 * and history), Edit (name, range, values grid: a renamed value's items follow; a value in use can't be removed), Merge
 * (ERPNext's rename-merge: every item with one value takes the other) and Disable / Enable. Rights: itemAttribute_*
 */
export default function ItemAttributes() {
  const { showSuccess, showError, showWarning } = useCustomToast();
  const { hasPermission } = usePermission();
  const queryClient = useQueryClient();
  const mayAdd = hasPermission("itemAttribute_create");
  const mayChange = hasPermission("itemAttribute_update");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("active");
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState(null);
  const [merge, setMerge] = useState(null);
  const [saving, setSaving] = useState(false);

  const done = () => {
    setReload((n) => n + 1);
    queryClient.invalidateQueries({ queryKey: ITEM_MASTER_KEY });
  };
  const send = async (action, title, words, after) => {
    setSaving(true);
    try {
      const res = await action();
      showSuccess(title, typeof words === "function" ? words(res?.data) : words);
      after?.(res?.data);
      done();
    } catch (err) {
      showError("Not saved", err.response?.data?.message || err.message || "Could not save the attribute");
    } finally {
      setSaving(false);
    }
  };
  const open = async (r) => {
    try {
      const res = await apiClient.get(`${PATH}/${r._id}`);
      return res.data;
    } catch (err) {
      showError("Could not open", err.response?.data?.message || err.message || "Could not read the attribute");
      return null;
    }
  };
  const openEdit = async (r) => {
    const a = await open(r);
    if (!a) return;
    setForm({
      id: a._id, paperField: a.paperField, attributeName: a.attributeName, numericValues: a.numericValues, fromRange: a.fromRange ?? "", toRange: a.toRange ?? "", increment: a.increment ?? "",
      values: (a.attributeValues || []).map((v) => ({ _id: v._id, attributeValue: v.attributeValue, abbr: v.abbr, items: v.items })),
    });
  };
  const openMerge = async (r) => {
    const a = await open(r);
    if (a) setMerge({ attribute: a, value: "", into: "", reason: "" });
  };
  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const setValue = (i, key, value) => setForm((f) => ({ ...f, values: f.values.map((v, j) => (j === i ? { ...v, [key]: value } : v)) }));
  const save = () => {
    const body = {
      attributeName: form.attributeName, numericValues: !!form.numericValues,
      ...(form.numericValues ? { fromRange: form.fromRange, toRange: form.toRange, increment: form.increment } : { values: form.values.map((v) => ({ ...(v._id ? { _id: v._id } : {}), attributeValue: v.attributeValue, abbr: v.abbr || undefined })) }),
    };
    return send(() => (form.id ? apiClient.put(`${PATH}/${form.id}`, body) : apiClient.post(PATH, body)), "Saved", `Item attribute ${form.attributeName} saved`, () => setForm(null));
  };
  const setDisabled = (r, disabled, reason) => send(() => apiClient.post(`${PATH}/${r._id}/disabled`, { disabled, ...(reason ? { reason } : {}) }), "Saved", `${r.attributeName} ${disabled ? "is disabled" : "is enabled"}`);
  const doMerge = () => send(
    () => apiClient.post(`${PATH}/${merge.attribute._id}/merge`, { value: merge.value, into: merge.into, reason: merge.reason || null }),
    "Merged",
    (out) => {
      const from = merge.attribute.attributeValues.find((v) => v._id === merge.value)?.attributeValue;
      const into = merge.attribute.attributeValues.find((v) => v._id === merge.into)?.attributeValue;
      return `${from} merged into ${into}: ${out?.itemsMoved ?? 0} item${out?.itemsMoved === 1 ? "" : "s"} moved${out?.templatesMerged ? `, ${out.templatesMerged} template${out.templatesMerged === 1 ? "" : "s"} handed their papers over` : ""}`;
    },
    (out) => {
      if (out?.sameName?.length) showWarning("Same name twice", `These papers now share a name with another active paper: ${out.sameName.join("; ")}. Make the extra one inactive.`);
      setMerge(null);
    },
  );
  const mergeValues = merge?.attribute?.attributeValues || [];

  return (
    <>
      <Helmet><title>Item Attribute | Parthoffset</title></Helmet>
      <ListingLayout
        url={PATH}
        jobSheetStyle
        searchFields={["attributeName"]}
        preFilters={{ attributeStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        reload={reload}
        columns={[
          { name: "Attribute Name", value: "attributeName", render: (r) => <Text as="span" fontWeight="semibold">{r.attributeName}</Text> },
          { name: "Numeric Values", value: "numericValues", render: (r) => (r.numericValues ? `${num(r.fromRange)} to ${num(r.toRange)}, by ${num(r.increment)}` : "No") },
          { name: "Values", value: "values", render: (r) => (r.numericValues ? "-" : r.values ?? 0) },
          { name: "Items", value: "items", render: (r) => r.items ?? 0 },
          { name: "Built In", value: "paperField", render: (r) => (r.paperField ? "Yes" : "No") },
          { name: "Status", value: "disabled", render: (r) => <StatusBadge tabs={TABS} status={stateOf(r)} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="item-attribute-tabs" />}
        createPermission={mayAdd}
        onCreateClick={() => setForm({ attributeName: "", numericValues: false, fromRange: "", toRange: "", increment: "", values: [{ attributeValue: "", abbr: "" }] })}
        updatePermission={mayChange}
        onEditClick={openEdit}
        deletePermission={false}
        viewPermission
        ViewComponent={ItemAttributeView}
        actionsWidth={mayChange ? "230px" : null}
        renderExtraActions={mayChange ? (r) => (
          <>
            {!r.numericValues && !r.disabled && <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => openMerge(r)}>Merge</CustomButton>}
            {r.paperField ? null : !r.disabled ? (
              <CustomAlertDialog
                button={<CustomButton variant="outline" style={small} isDisabled={saving}>Disable</CustomButton>}
                title={`Disable ${r.attributeName}`}
                description={`${r.attributeName} will no longer be offered for new items. The ${r.items ?? 0} item${r.items === 1 ? "" : "s"} that have it keep it.`}
                confirmFunction={(reason) => setDisabled(r, true, reason)}
                confirmButton="Disable"
                cancelButton="Close"
                moduleName="itemAttribute"
                deactivating
                confirmColorScheme="blue"
              />
            ) : <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => setDisabled(r, false)}>Enable</CustomButton>}
          </>
        ) : null}
        moduleName="item-attributes"
      />

      <Modal isOpen={!!form} onClose={() => setForm(null)} size="xl">
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? `Change ${form.attributeName}` : "Add item attribute"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <Stack spacing={3}>
                <FormControl isRequired>
                  <CustomFormLabel>Attribute Name</CustomFormLabel>
                  <Input size="sm" aria-label="Attribute Name" value={form.attributeName} maxLength={100} placeholder="Colour" onChange={(e) => set("attributeName", e.target.value)} />
                  {form.paperField && <Text fontSize="xs" color="gray.600" mt={1}>Built in: it holds {BUILT_IN[form.paperField]}. It may be renamed; it stays enabled.</Text>}
                </FormControl>
                <Checkbox size="sm" isChecked={!!form.numericValues} isDisabled={!!form.paperField || form.values?.some((v) => v.items)} onChange={(e) => set("numericValues", e.target.checked)}>Numeric Values</Checkbox>
                {form.numericValues ? (
                  <SimpleGrid columns={3} spacing={3}>
                    <FormControl isRequired><CustomFormLabel>From Range</CustomFormLabel><Input size="sm" type="number" aria-label="From Range" value={form.fromRange} onChange={(e) => set("fromRange", e.target.value)} /></FormControl>
                    <FormControl isRequired><CustomFormLabel>To Range</CustomFormLabel><Input size="sm" type="number" aria-label="To Range" value={form.toRange} onChange={(e) => set("toRange", e.target.value)} /></FormControl>
                    <FormControl isRequired><CustomFormLabel>Increment</CustomFormLabel><Input size="sm" type="number" aria-label="Increment" value={form.increment} onChange={(e) => set("increment", e.target.value)} /></FormControl>
                  </SimpleGrid>
                ) : (
                  <Box>
                    <Text fontSize="sm" fontWeight="600" mb={1}>Item Attribute Values</Text>
                    <Table size="sm" data-testid="attribute-values">
                      <Thead><Tr><Th w="40px">No.</Th><Th>Attribute Value</Th><Th>Abbreviation</Th><Th w="50px" /></Tr></Thead>
                      <Tbody>
                        {form.values.map((v, i) => (
                          <Tr key={v._id || `new-${i}`}>
                            <Td fontSize="xs">{i + 1}</Td>
                            <Td><Input size="xs" aria-label={`Attribute Value ${i + 1}`} value={v.attributeValue} placeholder={form.paperField === "size" ? "23 x 36 in" : "Value"} onChange={(e) => setValue(i, "attributeValue", e.target.value)} /></Td>
                            <Td><Input size="xs" aria-label={`Abbreviation ${i + 1}`} value={v.abbr} placeholder="Made from the value" onChange={(e) => setValue(i, "abbr", e.target.value)} /></Td>
                            <Td>
                              <IconButton size="xs" variant="ghost" aria-label={`Remove value ${i + 1}`} icon={<FiTrash2 />} isDisabled={!!v.items}
                                title={v.items ? `On ${v.items} item${v.items === 1 ? "" : "s"}: merge it into another value instead` : "Remove"}
                                onClick={() => setForm((f) => ({ ...f, values: f.values.filter((_, j) => j !== i) }))} />
                            </Td>
                          </Tr>
                        ))}
                      </Tbody>
                    </Table>
                    <HStack mt={2}>
                      <CustomButton variant="outline" style={small} leftIcon={<FiPlus />} onClick={() => setForm((f) => ({ ...f, values: [...f.values, { attributeValue: "", abbr: "" }] }))}>Add Row</CustomButton>
                    </HStack>
                    <Text fontSize="xs" color="gray.600" mt={2}>A value is once however it is cased or spaced. Renamed, the items that have it follow. A value on an item can't be removed: merge it instead.</Text>
                  </Box>
                )}
              </Stack>
            </ModalBody>
            <ModalFooter><CustomButton onClick={save} isLoading={saving} style={main} isDisabled={!form.attributeName.trim()}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>

      <Modal isOpen={!!merge} onClose={() => setMerge(null)}>
        <ModalOverlay />
        {merge && (
          <ModalContent>
            <ModalHeader fontSize="md">Merge a value of {merge.attribute.attributeName}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <Stack spacing={3}>
                <FormControl isRequired>
                  <CustomFormLabel>Value to merge</CustomFormLabel>
                  <Select size="sm" aria-label="Value to merge" value={merge.value} onChange={(e) => setMerge((m) => ({ ...m, value: e.target.value }))}>
                    <option value="">Choose the value that goes</option>
                    {mergeValues.map((v) => <option key={v._id} value={v._id}>{v.attributeValue} ({v.items} item{v.items === 1 ? "" : "s"})</option>)}
                  </Select>
                </FormControl>
                <FormControl isRequired>
                  <CustomFormLabel>Merge into</CustomFormLabel>
                  <Select size="sm" aria-label="Merge into" value={merge.into} onChange={(e) => setMerge((m) => ({ ...m, into: e.target.value }))}>
                    <option value="">Choose the value to keep</option>
                    {mergeValues.filter((v) => v._id !== merge.value).map((v) => <option key={v._id} value={v._id}>{v.attributeValue}</option>)}
                  </Select>
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Reason</CustomFormLabel>
                  <Textarea size="sm" rows={2} aria-label="Reason" value={merge.reason} placeholder="Same mill spelt two ways" onChange={(e) => setMerge((m) => ({ ...m, reason: e.target.value }))} />
                </FormControl>
                <Text fontSize="sm" color="gray.700" data-testid="merge-words">
                  Every item with the first value takes the second (their names follow); a paper template whose family then is another&apos;s hands its papers to that one. The first value goes. This can&apos;t be undone.
                </Text>
              </Stack>
            </ModalBody>
            <ModalFooter><CustomButton onClick={doMerge} isLoading={saving} isDisabled={!merge.value || !merge.into} style={main}>Merge</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
