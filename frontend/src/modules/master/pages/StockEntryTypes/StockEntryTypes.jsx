import { useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Box, FormControl, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, SimpleGrid, Spinner, Stack, Text,
} from "@chakra-ui/react";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { CustomButton, CustomFormLabel } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import { StatusBadge, StatusTabs } from "../../../manufacturing/components/JobSheetParts";
import CustomAlertDialog from "../../../../Admin/components/CustomAlertDialog";
import MasterHistory from "../../components/MasterHistory";

const PATH = "/inventory/stock-entry-types";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["active", "inactive"] },
  active: { label: "Active", color: "#1BC5BD", statuses: ["active"] },
  inactive: { label: "Inactive", color: "#4A5568", statuses: ["inactive"] },
};
const stateOf = (r) => (r.status === 1 ? "active" : "inactive");
/** ERPNext's purposes (Stock Entry Type › Purpose), in its words */
const PURPOSES = [
  ["material_issue", "Material Issue"], ["material_receipt", "Material Receipt"], ["material_transfer", "Material Transfer"],
  ["material_transfer_for_manufacture", "Material Transfer for Manufacture"], ["material_consumption_for_manufacture", "Material Consumption for Manufacture"],
  ["manufacture", "Manufacture"], ["repack", "Repack"], ["send_to_subcontractor", "Send to Subcontractor"],
];

const Field = ({ label, children }) => (
  <Box>
    <Text fontSize="xs" color="gray.500" fontWeight="600">{label}</Text>
    <Text fontSize="sm">{children === 0 ? "0" : children || "-"}</Text>
  </Box>
);

/** One Stock Entry Type, read only (the list's View): its fields, where its stock is posted, and its history */
function StockEntryTypeView({ id }) {
  const [row, setRow] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    apiClient.get(`${PATH}/${id}`)
      .then((res) => { if (live) setRow(res.data); })
      .catch((err) => { if (live) setError(err.response?.data?.message || err.message || "Could not open the Stock Entry Type"); });
    return () => { live = false; };
  }, [id]);
  if (error) return <Text fontSize="sm" color="red.500">{error}</Text>;
  if (!row) return <Spinner size="sm" />;
  return (
    <Stack spacing={5} data-testid="stock-entry-type-view">
      <SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
        <Field label="Name">{row.name}</Field>
        <Field label="Purpose">{row.purposeLabel}</Field>
        <Field label="Standard">{row.isStandard ? "Yes: keeps its name and purpose" : "No"}</Field>
        <Field label="Status">{row.status === 1 ? "Active" : "Inactive"}</Field>
        <Field label="Its stock is posted by">{row.postedBy}</Field>
        <Field label="Documents">{row.documents ?? 0}</Field>
      </SimpleGrid>
      <MasterHistory history={row.history} words={{ name: "Name", purpose: "Purpose", status: "Status" }} />
    </Stack>
  );
}

/**
 * Master › Stock Entry Types (ERPNext: Stock Entry Type): a name and one of ERPNext's eight purposes. The standard type of
 * each purpose is always there and keeps its name and purpose; more may be added for a purpose ("Reel to Sheets" for
 * Repack). A type's purpose changes only while no document has it; made inactive, never deleted.
 * Rights: stockEntryType_read, stockEntryType_create, stockEntryType_update
 */
export default function StockEntryTypes() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const mayAdd = hasPermission("stockEntryType_create");
  const mayChange = hasPermission("stockEntryType_update");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("active");
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }));

  const send = async (action, words) => {
    setSaving(true);
    try {
      await action();
      showSuccess("Saved", words);
      setForm(null);
      setReload((n) => n + 1);
    } catch (err) {
      showError("Not saved", err.response?.data?.message || err.message || "Could not save the Stock Entry Type");
    } finally {
      setSaving(false);
    }
  };
  const save = () => {
    const body = { name: form.name, purpose: form.purpose };
    return send(() => (form.id ? apiClient.put(`${PATH}/${form.id}`, body) : apiClient.post(PATH, body)), `Stock Entry Type ${form.name} saved`);
  };
  const setStatus = (r, status, reason) => send(() => apiClient.post(`${PATH}/${r._id}/status`, { status, ...(reason ? { reason } : {}) }), `Stock Entry Type ${r.name} ${status ? "is active" : "is inactive"}`);

  return (
    <>
      <Helmet><title>Stock Entry Types | Parthoffset</title></Helmet>
      <ListingLayout
        url={PATH}
        jobSheetStyle
        searchFields={["name", "purposeLabel"]}
        preFilters={{ typeStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        reload={reload}
        columns={[
          { name: "Name", value: "name", render: (r) => <Text as="span" fontWeight="semibold">{r.name}</Text> },
          { name: "Purpose", value: "purposeLabel", render: (r) => r.purposeLabel },
          { name: "Standard", value: "isStandard", render: (r) => (r.isStandard ? "Yes" : "-") },
          { name: "Posted By", value: "postedBy", render: (r) => r.postedBy || "-" },
          { name: "Documents", value: "documents", render: (r) => r.documents ?? 0 },
          { name: "Status", value: "status", render: (r) => <StatusBadge tabs={TABS} status={stateOf(r)} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="stock-entry-type-tabs" />}
        createPermission={mayAdd}
        onCreateClick={() => setForm({ name: "", purpose: "repack" })}
        updatePermission={mayChange}
        disableEditCondition={(r) => r.isStandard}
        onEditClick={(r) => setForm({ id: r._id, name: r.name, purpose: r.purpose, documents: r.documents })}
        deletePermission={false}
        viewPermission
        ViewComponent={StockEntryTypeView}
        actionsWidth={mayChange ? "160px" : null}
        renderExtraActions={mayChange ? (r) => (
          r.isStandard ? null : r.status === 1 ? (
            <CustomAlertDialog
              button={<CustomButton variant="outline" style={small} isDisabled={saving}>Deactivate</CustomButton>}
              title={`Deactivate ${r.name}`}
              description={`${r.name} will no longer be offered on new Stock Entries. The ${r.documents ?? 0} document${r.documents === 1 ? "" : "s"} that have it keep it.`}
              confirmFunction={(reason) => setStatus(r, 0, reason)}
              confirmButton="Deactivate"
              cancelButton="Close"
              moduleName="stockEntryType"
              deactivating
              confirmColorScheme="blue"
            />
          ) : <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => setStatus(r, 1)}>Activate</CustomButton>
        ) : null}
        moduleName="stock-entry-types"
      />

      <Modal isOpen={!!form} onClose={() => setForm(null)}>
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? `Change ${form.name || "Stock Entry Type"}` : "New Stock Entry Type"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={1} spacing={3}>
                <FormControl isRequired>
                  <CustomFormLabel>Name</CustomFormLabel>
                  <Input size="sm" aria-label="Name" value={form.name} maxLength={140} placeholder="Reel to Sheets" onChange={(e) => set("name", e.target.value)} />
                </FormControl>
                <FormControl isRequired>
                  <CustomFormLabel>Purpose</CustomFormLabel>
                  <Select size="sm" aria-label="Purpose" value={form.purpose} isDisabled={!!form.id && form.documents > 0} onChange={(e) => set("purpose", e.target.value)}>
                    {PURPOSES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </Select>
                  {form.id && form.documents > 0 && <Text fontSize="xs" color="gray.600" mt={1}>Documents have this type: its purpose stays. Add a new type for another purpose.</Text>}
                </FormControl>
              </SimpleGrid>
            </ModalBody>
            <ModalFooter><CustomButton onClick={save} isLoading={saving} style={main} isDisabled={!form.name.trim()}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
