import { useState } from "react";
import { Helmet } from "react-helmet";
import {
  Checkbox, FormControl, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, SimpleGrid, Text, Wrap, WrapItem,
} from "@chakra-ui/react";
import { useQueryClient } from "@tanstack/react-query";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { CustomButton, CustomFormLabel } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import { StatusBadge, StatusTabs } from "../../../manufacturing/components/JobSheetParts";
import CustomAlertDialog from "../../../../Admin/components/CustomAlertDialog";
import useInventoryEnums, { ENUMS_QUERY_KEY } from "../../../inventory/hooks/useInventoryEnums";
import UnitView from "./UnitView";

const PATH = "/inventory/units";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };

/** The tabs (owner 2026-11-17: the Job Sheet Preparation list on the masters; the Inactive tab in place of Show inactive) */
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["active", "inactive"] },
  active: { label: "Active", color: "#1BC5BD", statuses: ["active"] },
  inactive: { label: "Inactive", color: "#4A5568", statuses: ["inactive"] },
};
const stateOf = (r) => (r.status === 1 ? "active" : "inactive");
const listWords = (list) => (list?.length ? list.join(", ") : "-");

/**
 * Master › Units (ERPNext: UOM): the company's units of measure, which every unit box offers and every document is
 * checked against. Each one's code (what documents keep: it never changes once made), its name on the forms, the
 * decimals a quantity of it keeps (0: whole numbers only), other spellings it is known by (kgs, sheet) and the item types
 * whose forms offer it (every unit is offered for Other). The Job Sheet Preparation list (owner 2026-11-17): the search
 * box, the tabs, and each row's Actions: View (the unit and its change history) and Edit (its form); Deactivate /
 * Activate beside them. The units the platform's own figures are in (Sheets, Pcs …) stay active with their decimals
 */
export default function Units() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const queryClient = useQueryClient();
  const { options } = useInventoryEnums();
  const itemTypes = options("itemTypes").filter((t) => t.value !== "other");
  const mayAdd = hasPermission("unit_create");
  const mayChange = hasPermission("unit_update");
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
      // Every unit box reads the units from the enums: they read them again
      queryClient.invalidateQueries({ queryKey: ENUMS_QUERY_KEY });
    } catch (err) {
      showError("Not saved", err.response?.data?.message || err.message || "Could not save the unit");
    } finally {
      setSaving(false);
    }
  };
  const save = () => {
    const { id, standing: _standing, ...v } = form;
    const body = { ...v, decimals: v.decimals === "" ? 0 : Number(v.decimals), aliases: String(v.aliases || "").split(",").map((a) => a.trim()).filter(Boolean) };
    if (id) delete body.code;
    return send(() => (id ? apiClient.put(`${PATH}/${id}`, body) : apiClient.post(PATH, body)), `Unit ${form.code} saved`);
  };
  // Made inactive with a reason from Master › Reasons (record cancelled); made active again with none
  const setStatus = (r, status, reason) => send(() => apiClient.post(`${PATH}/${r._id}/status`, { status, ...(reason ? { reason } : {}) }), `${r.code} ${status ? "is active" : "is inactive"}`);
  const toggleType = (type) => setForm((f) => ({ ...f, itemTypes: f.itemTypes.includes(type) ? f.itemTypes.filter((t) => t !== type) : [...f.itemTypes, type] }));
  const typeWords = (list) => listWords((list || []).map((t) => itemTypes.find((x) => x.value === t)?.label || t));

  return (
    <>
      <Helmet><title>Units | Parthoffset</title></Helmet>
      <ListingLayout
        url={PATH}
        jobSheetStyle
        searchFields={["code", "label"]}
        preFilters={{ unitStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        reload={reload}
        columns={[
          { name: "Code", value: "code", render: (r) => <Text as="span" fontWeight="semibold">{r.code}</Text> },
          { name: "Name on Forms", value: "label", render: (r) => r.label || "-" },
          { name: "Decimals", value: "decimals", render: (r) => (r.decimals === 0 ? "Whole" : r.decimals) },
          { name: "Other Spellings", value: "aliases", render: (r) => listWords(r.aliases) },
          { name: "Offered For", value: "itemTypes", render: (r) => typeWords(r.itemTypes) },
          { name: "Unit Status", value: "status", render: (r) => <StatusBadge tabs={TABS} status={stateOf(r)} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="units-tabs" />}
        createPermission={mayAdd}
        onCreateClick={() => setForm({ code: "", label: "", decimals: 0, aliases: "", itemTypes: [] })}
        updatePermission={mayChange}
        onEditClick={(r) => setForm({ id: r._id, code: r.code, label: r.label, decimals: r.decimals, aliases: (r.aliases || []).join(", "), itemTypes: r.itemTypes || [], standing: r.standing })}
        deletePermission={false}
        viewPermission
        ViewComponent={UnitView}
        actionsWidth={mayChange ? "160px" : null}
        renderExtraActions={mayChange ? (r) => (
          r.standing ? null : r.status === 1 ? (
            <CustomAlertDialog
              button={<CustomButton variant="outline" style={small} isDisabled={saving}>Deactivate</CustomButton>}
              title={`Deactivate ${r.code}`}
              description={`${r.code} will no longer be offered for new items. Items and documents that have it keep it.`}
              confirmFunction={(reason) => setStatus(r, 0, reason)}
              confirmButton="Deactivate"
              cancelButton="Close"
              moduleName="unit"
              deactivating
              confirmColorScheme="blue"
            />
          ) : <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => setStatus(r, 1)}>Activate</CustomButton>
        ) : null}
        moduleName="units"
      />

      <Modal isOpen={!!form} onClose={() => setForm(null)}>
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? `Change ${form.code}` : "Add unit"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={1} spacing={3}>
                <FormControl>
                  <CustomFormLabel>Code</CustomFormLabel>
                  <Input size="sm" aria-label="Code" value={form.code} isDisabled={!!form.id} placeholder="Can" onChange={(e) => set("code", e.target.value)} />
                  {form.id && <Text fontSize="xs" color="gray.600" mt={1}>The code stays: documents keep it. For another code, add a new unit.</Text>}
                </FormControl>
                <FormControl><CustomFormLabel>Name on forms</CustomFormLabel><Input size="sm" aria-label="Name on forms" value={form.label} placeholder="Can (tin)" onChange={(e) => set("label", e.target.value)} /></FormControl>
                <FormControl>
                  <CustomFormLabel>Decimals</CustomFormLabel>
                  <Input size="sm" type="number" min={0} max={6} aria-label="Decimals" value={form.decimals} isDisabled={!!form.standing} onChange={(e) => set("decimals", e.target.value)} />
                  <Text fontSize="xs" color="gray.600" mt={1}>{form.standing ? "The platform's own figures are in this unit: its decimals stay." : "0: whole numbers only (sheets, pieces); 3: a Kg to the gram."}</Text>
                </FormControl>
                <FormControl><CustomFormLabel>Other spellings</CustomFormLabel><Input size="sm" aria-label="Other spellings" value={form.aliases} placeholder="cans, tin" onChange={(e) => set("aliases", e.target.value)} /></FormControl>
                <FormControl>
                  <CustomFormLabel>Offered for</CustomFormLabel>
                  <Wrap spacing={3}>
                    {itemTypes.map((t) => (
                      <WrapItem key={t.value}><Checkbox size="sm" isChecked={form.itemTypes.includes(t.value)} onChange={() => toggleType(t.value)}>{t.label}</Checkbox></WrapItem>
                    ))}
                  </Wrap>
                  <Text fontSize="xs" color="gray.600" mt={1}>Every unit is offered for Other items.</Text>
                </FormControl>
              </SimpleGrid>
            </ModalBody>
            <ModalFooter><CustomButton onClick={save} isLoading={saving} style={main}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
