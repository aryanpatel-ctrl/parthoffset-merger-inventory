import { useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Box, FormControl, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, SimpleGrid, Spinner, Stack, Table, Tbody, Td, Text, Textarea, Th, Thead, Tr,
} from "@chakra-ui/react";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { CustomButton, CustomFormLabel } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import { StatusBadge, StatusTabs } from "../../../manufacturing/components/JobSheetParts";
import CustomAlertDialog from "../../../../Admin/components/CustomAlertDialog";
import MasterHistory from "../../components/MasterHistory";

const PATH = "/inventory/machine-types";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["active", "inactive"] },
  active: { label: "Active", color: "#1BC5BD", statuses: ["active"] },
  inactive: { label: "Inactive", color: "#4A5568", statuses: ["inactive"] },
};
const stateOf = (r) => (r.status === 1 ? "active" : "inactive");
const PLACES = { machine: "Machine", work_area: "Work area", job_worker: "Job worker" };
const hoursWords = (v) => (v === null || v === undefined ? "-" : `${v} h`);

const Field = ({ label, children }) => (
  <Box>
    <Text fontSize="xs" color="gray.500" fontWeight="600">{label}</Text>
    <Text fontSize="sm">{children === 0 ? "0" : children || "-"}</Text>
  </Box>
);

/** One machine type, read only (the list's View): its fields, its machines (ERPNext: the type's Workstations) and its history */
function MachineTypeView({ id }) {
  const [row, setRow] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    apiClient.get(`${PATH}/${id}`)
      .then((res) => { if (live) setRow(res.data); })
      .catch((err) => { if (live) setError(err.response?.data?.message || err.message || "Could not open the machine type"); });
    return () => { live = false; };
  }, [id]);
  if (error) return <Text fontSize="sm" color="red.500">{error}</Text>;
  if (!row) return <Spinner size="sm" />;
  return (
    <Stack spacing={5} data-testid="machine-type-view">
      <SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
        <Field label="Workstation Type">{row.name}</Field>
        <Field label="Code">{row.code}</Field>
        <Field label="Working Hours per Day">{hoursWords(row.workingHoursPerDay)}</Field>
        <Field label="Status">{row.status === 1 ? "Active" : "Inactive"}</Field>
        <Field label="Description">{row.description}</Field>
      </SimpleGrid>
      <Box>
        <Text fontSize="sm" fontWeight="600" mb={2}>Machines ({(row.machineList || []).length})</Text>
        {(row.machineList || []).length ? (
          <Table size="sm" variant="simple">
            <Thead><Tr><Th>Code</Th><Th>Machine</Th><Th>Kind</Th><Th>Status</Th></Tr></Thead>
            <Tbody>
              {row.machineList.map((m) => (
                <Tr key={m._id || m.id}><Td>{m.code}</Td><Td>{m.name}</Td><Td>{PLACES[m.placeKind] || m.placeKind}</Td><Td>{m.status === 1 ? "Active" : "Inactive"}</Td></Tr>
              ))}
            </Tbody>
          </Table>
        ) : <Text fontSize="sm" color="gray.500">No machine has this type yet.</Text>}
      </Box>
      <MasterHistory history={row.history} words={{ code: "Code", name: "Workstation Type", workingHoursPerDay: "Working Hours per Day", description: "Description", status: "Status" }} />
    </Stack>
  );
}

/**
 * Master › Machine Types (report 2026-12-01 item 10; ERPNext: Workstation Type): the types a machine is chosen from
 * (Printing machine, Die cutting machine, Work area …), each with its words and the hours such a machine usually works
 * a day (a new machine of the type starts with them). No rates (owner rule: no cost). The code never changes; made
 * inactive, never deleted. Rights: machineType_read, machineType_create, machineType_update
 */
export default function MachineTypes() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const mayAdd = hasPermission("machineType_create");
  const mayChange = hasPermission("machineType_update");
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
      showError("Not saved", err.response?.data?.message || err.message || "Could not save the machine type");
    } finally {
      setSaving(false);
    }
  };
  const save = () => {
    const body = { name: form.name, workingHoursPerDay: form.workingHoursPerDay === "" ? null : Number(form.workingHoursPerDay), description: form.description || null };
    return send(() => (form.id ? apiClient.put(`${PATH}/${form.id}`, body) : apiClient.post(PATH, { ...body, ...(form.code ? { code: form.code } : {}) })), `Machine type ${form.name} saved`);
  };
  const setStatus = (r, status, reason) => send(() => apiClient.post(`${PATH}/${r._id}/status`, { status, ...(reason ? { reason } : {}) }), `Machine type ${r.name} ${status ? "is active" : "is inactive"}`);

  return (
    <>
      <Helmet><title>Workstation Types | Parthoffset</title></Helmet>
      <ListingLayout
        url={PATH}
        jobSheetStyle
        searchFields={["name", "code", "description"]}
        preFilters={{ typeStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        reload={reload}
        columns={[
          { name: "Workstation Type", value: "name", render: (r) => <Text as="span" fontWeight="semibold">{r.name}</Text> },
          { name: "Code", value: "code", render: (r) => r.code },
          { name: "Working Hours per Day", value: "workingHoursPerDay", render: (r) => hoursWords(r.workingHoursPerDay) },
          { name: "Machines", value: "machines", render: (r) => r.machines ?? 0 },
          { name: "Status", value: "status", render: (r) => <StatusBadge tabs={TABS} status={stateOf(r)} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="machine-type-tabs" />}
        createPermission={mayAdd}
        onCreateClick={() => setForm({ code: "", name: "", workingHoursPerDay: "", description: "" })}
        updatePermission={mayChange}
        onEditClick={(r) => setForm({ id: r._id, code: r.code, name: r.name, workingHoursPerDay: r.workingHoursPerDay ?? "", description: r.description || "" })}
        deletePermission={false}
        viewPermission
        ViewComponent={MachineTypeView}
        actionsWidth={mayChange ? "160px" : null}
        renderExtraActions={mayChange ? (r) => (
          r.status === 1 ? (
            <CustomAlertDialog
              button={<CustomButton variant="outline" style={small} isDisabled={saving}>Deactivate</CustomButton>}
              title={`Deactivate ${r.name}`}
              description={`${r.name} will no longer be offered for new machines. The ${r.machines ?? 0} machine${r.machines === 1 ? "" : "s"} that have it keep it.`}
              confirmFunction={(reason) => setStatus(r, 0, reason)}
              confirmButton="Deactivate"
              cancelButton="Close"
              moduleName="machineType"
              deactivating
              confirmColorScheme="blue"
            />
          ) : <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => setStatus(r, 1)}>Activate</CustomButton>
        ) : null}
        moduleName="machine-types"
      />

      <Modal isOpen={!!form} onClose={() => setForm(null)}>
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? `Change ${form.name || "workstation type"}` : "New Workstation Type"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={1} spacing={3}>
                <FormControl isRequired>
                  <CustomFormLabel>Workstation Type</CustomFormLabel>
                  <Input size="sm" aria-label="Workstation Type" value={form.name} maxLength={60} placeholder="Printing machine" onChange={(e) => set("name", e.target.value)} />
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Code</CustomFormLabel>
                  <Input size="sm" aria-label="Code" value={form.code} isDisabled={!!form.id} maxLength={20} placeholder="Made from the name"
                    onChange={(e) => set("code", e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ""))} />
                  {form.id && <Text fontSize="xs" color="gray.600" mt={1}>The code stays. For another type, add a new one.</Text>}
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Working Hours per Day</CustomFormLabel>
                  <Input size="sm" type="number" min="0" max="24" step="0.5" aria-label="Working Hours per Day" value={form.workingHoursPerDay} onChange={(e) => set("workingHoursPerDay", e.target.value)} />
                  <Text fontSize="xs" color="gray.600" mt={1}>A new machine of this type starts with these hours (its own hours win).</Text>
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Description</CustomFormLabel>
                  <Textarea size="sm" rows={2} aria-label="Description" value={form.description} onChange={(e) => set("description", e.target.value)} />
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
