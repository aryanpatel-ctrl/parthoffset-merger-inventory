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
import { StatusBadge, StatusTabs } from "../../../../shared/list/StatusParts";
import { formatDate } from "../../../../shared/doc/format.js";
import CustomAlertDialog from "../../../../Admin/components/CustomAlertDialog";

const PATH = "/qc-instruments";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };

/** In use, its calibration over, or not used any more */
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["active", "due", "inactive"] },
  active: { label: "Active", color: "#1BC5BD", statuses: ["active"] },
  due: { label: "Calibration due", color: "#E53E3E", statuses: ["due"] },
  inactive: { label: "Inactive", color: "#4A5568", statuses: ["inactive"] },
};
const BLANK = { code: "", name: "", calibratedOn: "", dueOn: "", certificateNo: "" };

/**
 * QC Instruments (owner 2027-01-01): what QC reads with (a densitometer, a GSM cutter, a caliper), each with the day it was
 * calibrated and the day it is due again. A QC template's check point names one; past its day it reads nothing
 */
export default function QcInstruments() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const mayAdd = hasPermission("jobcardgenerate_update");
  const mayChange = hasPermission("jobcardgenerate_update");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("all");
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
      showError("Not saved", err.response?.data?.message || err.message || "Could not save the instrument");
    } finally {
      setSaving(false);
    }
  };
  const save = () => {
    const { id, ...v } = form;
    return send(() => (id ? apiClient.put(`${PATH}/${id}`, v) : apiClient.post(PATH, v)), `${form.name} saved`);
  };
  // Made inactive with a reason from Master › Reasons (record cancelled); made active again with none
  const setStatus = (r, status, reason) => send(() => apiClient.post(`${PATH}/${r._id}/status`, { status, ...(reason ? { reason } : {}) }), `${r.name} ${status ? "is active" : "is inactive"}`);

  return (
    <>
      <Helmet><title>QC Instruments | Parthoffset</title></Helmet>
      <ListingLayout
        url={PATH}
        jobSheetStyle
        searchFields={["name", "code"]}
        preFilters={{ instrumentStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        reload={reload}
        columns={[
          { name: "Code", value: "code", render: (r) => <Text as="span" fontWeight="semibold">{r.code}</Text> },
          { name: "Name", value: "name", render: (r) => r.name },
          { name: "Calibrated on", value: "calibratedOn", render: (r) => (r.calibratedOn ? formatDate(r.calibratedOn) : "-") },
          { name: "Due again", value: "dueOn", render: (r) => <Text as="span" color={r.overdue ? "red.600" : undefined}>{r.dueOn ? formatDate(r.dueOn) : "-"}</Text> },
          { name: "Certificate", value: "certificateNo", render: (r) => r.certificateNo || "-" },
          { name: "Instrument Status", value: "state", render: (r) => <StatusBadge tabs={TABS} status={r.state} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="instruments-tabs" />}
        createPermission={mayAdd}
        onCreateClick={() => setForm({ ...BLANK })}
        updatePermission={mayChange}
        onEditClick={(r) => setForm({ id: r._id, ...Object.fromEntries(Object.keys(BLANK).map((k) => [k, r[k] || ""])) })}
        deletePermission={false}
        viewPermission
        actionsWidth={mayChange ? "160px" : null}
        renderExtraActions={mayChange ? (r) => (
          r.status === 1 ? (
            <CustomAlertDialog
              button={<CustomButton variant="outline" style={small} isDisabled={saving}>Deactivate</CustomButton>}
              title={`Deactivate ${r.name}`}
              description={`${r.name} will no longer be chosen on QC templates.`}
              confirmFunction={(reason) => setStatus(r, 0, reason)}
              confirmButton="Deactivate"
              cancelButton="Close"
              moduleName="qcInstrument"
              deactivating
              confirmColorScheme="blue"
            />
          ) : <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => setStatus(r, 1)}>Activate</CustomButton>
        ) : null}
        moduleName="qcInstruments"
      />

      <Modal isOpen={!!form} onClose={() => setForm(null)}>
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? `Change ${form.name}` : "Add instrument"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={1} spacing={3}>
                {[["Code", "code", "text", 40], ["Name", "name", "text", 80], ["Calibrated on", "calibratedOn", "date"], ["Due again", "dueOn", "date"], ["Certificate number", "certificateNo", "text", 80]].map(([label, k, type, max]) => (
                  <FormControl key={k}><CustomFormLabel>{label}</CustomFormLabel><Input size="sm" type={type} maxLength={max} aria-label={label} value={form[k]} onChange={(e) => setForm((f) => ({ ...f, [k]: e.target.value }))} /></FormControl>
                ))}
              </SimpleGrid>
            </ModalBody>
            <ModalFooter><CustomButton onClick={save} isLoading={saving} style={main}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
