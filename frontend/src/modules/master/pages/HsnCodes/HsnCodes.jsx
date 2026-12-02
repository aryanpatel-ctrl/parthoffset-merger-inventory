import { useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Box, FormControl, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, SimpleGrid, Spinner, Stack, Text, Textarea,
} from "@chakra-ui/react";
import { useQueryClient } from "@tanstack/react-query";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { CustomButton, CustomFormLabel } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import { StatusBadge, StatusTabs } from "../../../manufacturing/components/JobSheetParts";
import CustomAlertDialog from "../../../../Admin/components/CustomAlertDialog";
import MasterHistory from "../../components/MasterHistory";
import { TaxesGrid, taxesBody, taxesFrom } from "../../components/ItemMasterFields";
import { ITEM_MASTER_KEY } from "../../hooks/useItemMasterOptions";

const PATH = "/inventory/hsn-codes";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["active", "inactive"] },
  active: { label: "Enabled", color: "#1BC5BD", statuses: ["active"] },
  inactive: { label: "Disabled", color: "#4A5568", statuses: ["inactive"] },
};
const stateOf = (r) => (r.disabled ? "inactive" : "active");
/** The taxes rows in words: "GST 12% (from 2026-04-01)" */
export const taxesWords = (taxes) => ((taxes || []).length
  ? taxes.map((t) => `${t.title || `${t.gstRate}%`}${t.validFrom ? ` (from ${String(t.validFrom).slice(0, 10)})` : ""}`).join(", ")
  : "-");

const Field = ({ label, children }) => (
  <Box>
    <Text fontSize="xs" color="gray.500" fontWeight="600">{label}</Text>
    <Text fontSize="sm">{children === 0 ? "0" : children || "-"}</Text>
  </Box>
);

const WORDS = { hsnCode: "HSN Code", description: "Description", taxes: "Taxes", disabled: "Disabled" };

/** One GST HSN Code, read only (the list's View): its taxes rows and change history */
function HsnCodeView({ id }) {
  const [row, setRow] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    apiClient.get(`${PATH}/${id}`)
      .then((res) => { if (live) setRow(res.data); })
      .catch((err) => { if (live) setError(err.response?.data?.message || err.message || "Could not open the HSN code"); });
    return () => { live = false; };
  }, [id]);
  if (error) return <Text fontSize="sm" color="red.500">{error}</Text>;
  if (!row) return <Spinner size="sm" />;
  return (
    <Stack spacing={5} data-testid="hsn-view">
      <SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
        <Field label="HSN Code">{row.hsnCode}</Field>
        <Field label="Status">{row.disabled ? "Disabled" : "Enabled"}</Field>
        <Field label="Items">{row.items}</Field>
        <Field label="Description">{row.description}</Field>
      </SimpleGrid>
      <TaxesGrid value={taxesFrom(row.taxes)} isReadOnly helper="An item with no taxes of its own nor in its item group takes the row valid on the line's date" />
      <MasterHistory history={row.history} words={WORDS} />
    </Stack>
  );
}

/**
 * Master › GST HSN Code (india_compliance: GST HSN Code with its taxes; report 2026-12-01 item 11): the codes an item's
 * HSN is chosen from, each with its words and its taxes rows (an Item Tax Template from a date). A purchase line's GST:
 * the item's own taxes, else its item group's, else its HSN code's, else the purchasing setting. The code never changes
 * (items and documents keep it); disabled, never deleted. Rights: hsn_read, hsn_create, hsn_update
 */
export default function HsnCodes() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const queryClient = useQueryClient();
  const mayAdd = hasPermission("hsn_create");
  const mayChange = hasPermission("hsn_update");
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
      queryClient.invalidateQueries({ queryKey: ITEM_MASTER_KEY });
    } catch (err) {
      showError("Not saved", err.response?.data?.message || err.message || "Could not save the HSN code");
    } finally {
      setSaving(false);
    }
  };
  const openEdit = async (r) => {
    try {
      const res = await apiClient.get(`${PATH}/${r._id}`);
      setForm({ id: r._id, hsnCode: r.hsnCode, description: res.data?.description || "", taxes: taxesFrom(res.data?.taxes) });
    } catch (err) {
      showError("Could not open", err.response?.data?.message || err.message || "Could not read the HSN code");
    }
  };
  const save = () => {
    const body = { description: form.description || null, taxes: taxesBody(form.taxes) };
    return send(() => (form.id ? apiClient.put(`${PATH}/${form.id}`, body) : apiClient.post(PATH, { ...body, hsnCode: form.hsnCode })), `HSN ${form.hsnCode} saved`);
  };
  const setDisabled = (r, disabled, reason) => send(() => apiClient.post(`${PATH}/${r._id}/disabled`, { disabled, ...(reason ? { reason } : {}) }), `HSN ${r.hsnCode} is ${disabled ? "disabled" : "enabled"}`);

  return (
    <>
      <Helmet><title>GST HSN Code | Parthoffset</title></Helmet>
      <ListingLayout
        url={PATH}
        jobSheetStyle
        searchFields={["hsnCode", "description"]}
        preFilters={{ hsnStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        reload={reload}
        columns={[
          { name: "HSN Code", value: "hsnCode", render: (r) => <Text as="span" fontWeight="semibold">{r.hsnCode}</Text> },
          { name: "Description", value: "description", render: (r) => r.description || "-" },
          { name: "Taxes", value: "taxes", render: (r) => taxesWords(r.taxes) },
          { name: "Items", value: "items", render: (r) => r.items ?? 0 },
          { name: "Status", value: "disabled", render: (r) => <StatusBadge tabs={TABS} status={stateOf(r)} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="hsn-tabs" />}
        createPermission={mayAdd}
        onCreateClick={() => setForm({ hsnCode: "", description: "", taxes: [] })}
        updatePermission={mayChange}
        onEditClick={openEdit}
        deletePermission={false}
        viewPermission
        ViewComponent={HsnCodeView}
        actionsWidth={mayChange ? "160px" : null}
        renderExtraActions={mayChange ? (r) => (
          !r.disabled ? (
            <CustomAlertDialog
              button={<CustomButton variant="outline" style={small} isDisabled={saving}>Disable</CustomButton>}
              title={`Disable HSN ${r.hsnCode}`}
              description={`${r.hsnCode} will no longer be offered for new items. The ${r.items ?? 0} item${r.items === 1 ? "" : "s"} that have it keep it.`}
              confirmFunction={(reason) => setDisabled(r, true, reason)}
              confirmButton="Disable"
              cancelButton="Close"
              moduleName="hsnCode"
              deactivating
              confirmColorScheme="blue"
            />
          ) : <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => setDisabled(r, false)}>Enable</CustomButton>
        ) : null}
        moduleName="hsn-codes"
      />

      <Modal isOpen={!!form} onClose={() => setForm(null)} size="xl">
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? `GST HSN Code ${form.hsnCode}` : "New GST HSN Code"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={1} spacing={3}>
                <FormControl isRequired>
                  <CustomFormLabel>HSN Code</CustomFormLabel>
                  <Input size="sm" aria-label="HSN Code" value={form.hsnCode} isDisabled={!!form.id} placeholder="4810" inputMode="numeric"
                    onChange={(e) => set("hsnCode", e.target.value.replace(/[^0-9]/g, "").slice(0, 8))} />
                  <Text fontSize="xs" color="gray.600" mt={1}>{form.id ? "The code stays: items and documents keep it. For another code, add a new one." : "4, 6 or 8 digits."}</Text>
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Description</CustomFormLabel>
                  <Textarea size="sm" rows={2} aria-label="Description" value={form.description} placeholder="Paper and paperboard, coated" onChange={(e) => set("description", e.target.value)} />
                </FormControl>
                <TaxesGrid value={form.taxes} onChange={(rows) => set("taxes", rows)} helper="Its items with no taxes of their own nor in their item group take the row valid on the line's date" />
              </SimpleGrid>
            </ModalBody>
            <ModalFooter><CustomButton onClick={save} isLoading={saving} style={main} isDisabled={!form.hsnCode}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
