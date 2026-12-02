import { useState } from "react";
import { Helmet } from "react-helmet";
import { FormControl, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, SimpleGrid, Text } from "@chakra-ui/react";
import { useQueryClient } from "@tanstack/react-query";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { CustomButton, CustomFormLabel } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import { StatusBadge, StatusTabs } from "../../../manufacturing/components/JobSheetParts";
import CustomAlertDialog from "../../../../Admin/components/CustomAlertDialog";
import useInventoryEnums from "../../../inventory/hooks/useInventoryEnums";
import { ITEM_MASTER_KEY } from "../../hooks/useItemMasterOptions";
import { makeRecordView } from "../../components/MasterRecordView";

const PATH = "/inventory/item-tax-templates";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["active", "inactive"] },
  active: { label: "Enabled", color: "#1BC5BD", statuses: ["active"] },
  inactive: { label: "Disabled", color: "#4A5568", statuses: ["inactive"] },
};
/** india_compliance's GST treatments: one not Taxable is 0% */
const TREATMENTS = ["Taxable", "Nil-Rated", "Exempted", "Non-GST"];
const stateOf = (r) => (r.disabled ? "inactive" : "active");

const View = makeRecordView({
  path: PATH, noun: "item tax template", testId: "item-tax-template-view",
  words: { title: "Title", gstRate: "GST Rate", gstTreatment: "GST Treatment", disabled: "Disabled" },
  fields: (r) => [["Title", r.title], ["GST Rate", `${r.gstRate}%`], ["GST Treatment", r.gstTreatment], ["Used on", `${r.used ?? 0} taxes row${r.used === 1 ? "" : "s"}`], ["Status", r.disabled ? "Disabled" : "Enabled"]],
});

/**
 * Master › Item Tax Template (ERPNext: Item Tax Template; india_compliance's GST rate and treatment; report 2026-12-01):
 * the GST a taxes row of an item, an item group or a GST HSN Code gives. A title once, a rate slab, a treatment (Nil-Rated,
 * Exempted and Non-GST are 0%). Disabled, never deleted: the rows that have it keep it, no line takes it. Rights:
 * itemTaxTemplate_read, _create, _update
 */
export default function ItemTaxTemplates() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const queryClient = useQueryClient();
  const { options } = useInventoryEnums();
  const slabs = options("gstRates");
  const mayAdd = hasPermission("itemTaxTemplate_create");
  const mayChange = hasPermission("itemTaxTemplate_update");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("active");
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const set = (key, value) => setForm((f) => ({ ...f, [key]: value, ...(key === "gstTreatment" && value !== "Taxable" ? { gstRate: "0" } : {}) }));

  const send = async (action, words) => {
    setSaving(true);
    try {
      await action();
      showSuccess("Saved", words);
      setForm(null);
      setReload((n) => n + 1);
      queryClient.invalidateQueries({ queryKey: ITEM_MASTER_KEY });
    } catch (err) {
      showError("Not saved", err.response?.data?.message || err.message || "Could not save the item tax template");
    } finally {
      setSaving(false);
    }
  };
  const save = () => {
    const body = { title: form.title, gstRate: form.gstRate === "" ? null : Number(form.gstRate), gstTreatment: form.gstTreatment };
    return send(() => (form.id ? apiClient.put(`${PATH}/${form.id}`, body) : apiClient.post(PATH, body)), `${form.title} saved`);
  };
  const setDisabled = (r, disabled, reason) => send(() => apiClient.post(`${PATH}/${r._id}/disabled`, { disabled, ...(reason ? { reason } : {}) }), `${r.title} is ${disabled ? "disabled" : "enabled"}`);

  return (
    <>
      <Helmet><title>Item Tax Template | Parthoffset</title></Helmet>
      <ListingLayout
        url={PATH}
        jobSheetStyle
        searchFields={["title"]}
        preFilters={{ templateStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        reload={reload}
        columns={[
          { name: "Title", value: "title", render: (r) => <Text as="span" fontWeight="semibold">{r.title}</Text> },
          { name: "GST Rate", value: "gstRate", render: (r) => `${r.gstRate}%` },
          { name: "GST Treatment", value: "gstTreatment", render: (r) => r.gstTreatment },
          { name: "Used On", value: "used", render: (r) => r.used ?? 0 },
          { name: "Status", value: "disabled", render: (r) => <StatusBadge tabs={TABS} status={stateOf(r)} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="item-tax-template-tabs" />}
        createPermission={mayAdd}
        onCreateClick={() => setForm({ title: "", gstRate: "", gstTreatment: "Taxable" })}
        updatePermission={mayChange}
        onEditClick={(r) => setForm({ id: r._id, title: r.title, gstRate: String(r.gstRate), gstTreatment: r.gstTreatment })}
        deletePermission={false}
        viewPermission
        ViewComponent={View}
        actionsWidth={mayChange ? "160px" : null}
        renderExtraActions={mayChange ? (r) => (
          !r.disabled ? (
            <CustomAlertDialog
              button={<CustomButton variant="outline" style={small} isDisabled={saving}>Disable</CustomButton>}
              title={`Disable ${r.title}`}
              description={`${r.title} will no longer be offered on taxes rows, and no purchase line takes its GST. The rows that have it keep it.`}
              confirmFunction={(reason) => setDisabled(r, true, reason)}
              confirmButton="Disable"
              cancelButton="Close"
              moduleName="itemTaxTemplate"
              deactivating
              confirmColorScheme="blue"
            />
          ) : <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => setDisabled(r, false)}>Enable</CustomButton>
        ) : null}
        moduleName="item-tax-templates"
      />

      <Modal isOpen={!!form} onClose={() => setForm(null)}>
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? `Item Tax Template ${form.title}` : "New Item Tax Template"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={1} spacing={3}>
                <FormControl isRequired>
                  <CustomFormLabel>Title</CustomFormLabel>
                  <Input size="sm" aria-label="Title" value={form.title} placeholder="GST 18%" onChange={(e) => set("title", e.target.value)} />
                </FormControl>
                <FormControl isRequired>
                  <CustomFormLabel>GST Treatment</CustomFormLabel>
                  <Select size="sm" aria-label="GST Treatment" value={form.gstTreatment} onChange={(e) => set("gstTreatment", e.target.value)}>
                    {TREATMENTS.map((t) => <option key={t} value={t}>{t}</option>)}
                  </Select>
                </FormControl>
                <FormControl isRequired>
                  <CustomFormLabel>GST Rate</CustomFormLabel>
                  <Select size="sm" aria-label="GST Rate" value={form.gstRate} isDisabled={form.gstTreatment !== "Taxable"} onChange={(e) => set("gstRate", e.target.value)}>
                    <option value="">Select</option>
                    {slabs.map((o) => <option key={o.value} value={String(o.value)}>{o.label}</option>)}
                  </Select>
                  <Text fontSize="xs" color="gray.600" mt={1}>{form.gstTreatment === "Taxable" ? "A purchase line of an item with this template starts with this GST." : `${form.gstTreatment}: 0%.`}</Text>
                </FormControl>
              </SimpleGrid>
            </ModalBody>
            <ModalFooter><CustomButton onClick={save} isLoading={saving} style={main} isDisabled={!form.title || form.gstRate === ""}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
