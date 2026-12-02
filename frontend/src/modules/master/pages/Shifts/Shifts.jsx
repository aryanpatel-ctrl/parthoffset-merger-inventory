import { useState } from "react";
import { Helmet } from "react-helmet";
import {
  FormControl, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, SimpleGrid, Text,
} from "@chakra-ui/react";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { CustomButton, CustomFormLabel } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import { StatusBadge, StatusTabs } from "../../../manufacturing/components/JobSheetParts";
import CustomAlertDialog from "../../../../Admin/components/CustomAlertDialog";

const PATH = "/inventory/shifts";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };

/** The tabs (owner 2026-11-17: the Job Sheet Preparation list on the Setup masters; the Inactive tab in place of Show inactive) */
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["active", "inactive"] },
  active: { label: "Active", color: "#1BC5BD", statuses: ["active"] },
  inactive: { label: "Inactive", color: "#4A5568", statuses: ["inactive"] },
};
const stateOf = (r) => (r.status === 1 ? "active" : "inactive");

/**
 * A plant's shifts: a name and the time it starts and ends. One that ends before it starts runs past midnight. The Job
 * Sheet Preparation list (owner 2026-11-17): the search box, the tabs, and each row's Actions: View (the shift, read
 * only) and Edit (its form); Deactivate / Activate beside them
 */
export default function Shifts() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const mayAdd = hasPermission("shift_create");
  const mayChange = hasPermission("shift_update");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("active");
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);

  const send = async (action, words) => {
    setSaving(true);
    try {
      await action();
      showSuccess("Saved", words);
      setForm(null);
      setReload((n) => n + 1);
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
  // Made inactive with a reason from Master › Reasons (record cancelled); made active again with none
  const setStatus = (r, status, reason) => send(() => apiClient.post(`${PATH}/${r._id}/status`, { status, ...(reason ? { reason } : {}) }), `${r.name} ${status ? "is active" : "is inactive"}`);

  return (
    <>
      <Helmet><title>Shifts | Parthoffset</title></Helmet>
      <ListingLayout
        url={PATH}
        jobSheetStyle
        searchFields={["name"]}
        preFilters={{ shiftStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        reload={reload}
        columns={[
          { name: "Name", value: "name", render: (r) => <Text as="span" fontWeight="semibold">{r.name}</Text> },
          { name: "Plant", value: "plantName", render: (r) => r.plantName || "-" },
          { name: "Starts", value: "startsAt", render: (r) => r.startsAt || "-" },
          { name: "Ends", value: "endsAt", render: (r) => r.endsAt || "-" },
          { name: "Shift Status", value: "status", render: (r) => <StatusBadge tabs={TABS} status={stateOf(r)} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="shifts-tabs" />}
        createPermission={mayAdd}
        onCreateClick={() => setForm({ name: "", startsAt: "", endsAt: "" })}
        updatePermission={mayChange}
        onEditClick={(r) => setForm({ id: r._id, name: r.name, startsAt: r.startsAt, endsAt: r.endsAt })}
        deletePermission={false}
        viewPermission
        actionsWidth={mayChange ? "160px" : null}
        renderExtraActions={mayChange ? (r) => (
          r.status === 1 ? (
            <CustomAlertDialog
              button={<CustomButton variant="outline" style={small} isDisabled={saving}>Deactivate</CustomButton>}
              title={`Deactivate ${r.name}`}
              description={`The ${r.name} shift will no longer be chosen on new work.`}
              confirmFunction={(reason) => setStatus(r, 0, reason)}
              confirmButton="Deactivate"
              cancelButton="Close"
              moduleName="shift"
              deactivating
              confirmColorScheme="blue"
            />
          ) : <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => setStatus(r, 1)}>Activate</CustomButton>
        ) : null}
        moduleName="shifts"
      />

      <Modal isOpen={!!form} onClose={() => setForm(null)}>
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? `Change ${form.name}` : "Add shift"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={1} spacing={3}>
                <Text fontSize="sm" color="gray.600">A shift that ends before it starts runs past midnight, and its entries take the day it started.</Text>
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
