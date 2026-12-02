import { useState } from "react";
import { Helmet } from "react-helmet";
import { Checkbox, FormControl, HStack, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, SimpleGrid, Text } from "@chakra-ui/react";
import { useQueryClient } from "@tanstack/react-query";
import { Link as RouterLink } from "react-router-dom";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { CustomButton, CustomFormLabel } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import { StatusBadge, StatusTabs } from "../../../manufacturing/components/JobSheetParts";
import CustomAlertDialog from "../../../../Admin/components/CustomAlertDialog";
import { ITEM_MASTER_KEY } from "../../hooks/useItemMasterOptions";
import { makeRecordView } from "../../components/MasterRecordView";

const PATH = "/inventory/price-lists";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["active", "inactive"] },
  active: { label: "Enabled", color: "#1BC5BD", statuses: ["active"] },
  inactive: { label: "Disabled", color: "#4A5568", statuses: ["inactive"] },
};
const stateOf = (r) => (r.enabled ? "active" : "inactive");
const kindWords = (r) => [r.selling && "Selling", r.buying && "Buying"].filter(Boolean).join(", ");

const View = makeRecordView({
  path: PATH, noun: "price list", testId: "price-list-view",
  words: { priceListName: "Price List Name", currency: "Currency", selling: "Selling", buying: "Buying", enabled: "Enabled" },
  fields: (r) => [["Price List Name", r.priceListName], ["Currency", r.currency], ["For", kindWords(r)], ["Item Prices", r.prices ?? 0], ["Status", r.enabled ? "Enabled" : "Disabled"]],
  below: (r) => <Text fontSize="sm"><RouterLink to={`/item-prices?priceList=${r._id}`} style={{ color: "#275B9B" }}>Open its Item Prices</RouterLink></Text>,
});

/**
 * Master › Price List (ERPNext: Price List): a list of Item Prices, for selling (a Customer PO line's rate: the client's
 * default list, else Standard Selling) or buying (a PO line's rate: the supplier's default list, else its item group's,
 * else Standard Buying) or both, in its currency. Disabled, never deleted: its prices stay, no line takes them. Rights:
 * priceList_read, _create, _update
 */
export default function PriceLists() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const queryClient = useQueryClient();
  const mayAdd = hasPermission("priceList_create");
  const mayChange = hasPermission("priceList_update");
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
      showError("Not saved", err.response?.data?.message || err.message || "Could not save the price list");
    } finally {
      setSaving(false);
    }
  };
  const save = () => {
    const body = { priceListName: form.priceListName, currency: form.currency || "INR", selling: form.selling, buying: form.buying };
    return send(() => (form.id ? apiClient.put(`${PATH}/${form.id}`, body) : apiClient.post(PATH, body)), `${form.priceListName} saved`);
  };
  const setEnabled = (r, enabled, reason) => send(() => apiClient.post(`${PATH}/${r._id}/enabled`, { enabled, ...(reason ? { reason } : {}) }), `${r.priceListName} is ${enabled ? "enabled" : "disabled"}`);

  return (
    <>
      <Helmet><title>Price List | Parthoffset</title></Helmet>
      <ListingLayout
        url={PATH}
        jobSheetStyle
        searchFields={["priceListName"]}
        preFilters={{ listStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        reload={reload}
        columns={[
          { name: "Price List Name", value: "priceListName", render: (r) => <Text as="span" fontWeight="semibold">{r.priceListName}</Text> },
          { name: "Currency", value: "currency", render: (r) => r.currency },
          { name: "Selling", value: "selling", render: (r) => (r.selling ? "Yes" : "-") },
          { name: "Buying", value: "buying", render: (r) => (r.buying ? "Yes" : "-") },
          { name: "Item Prices", value: "prices", render: (r) => r.prices ?? 0 },
          { name: "Status", value: "enabled", render: (r) => <StatusBadge tabs={TABS} status={stateOf(r)} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="price-list-tabs" />}
        createPermission={mayAdd}
        onCreateClick={() => setForm({ priceListName: "", currency: "INR", selling: false, buying: false })}
        updatePermission={mayChange}
        onEditClick={(r) => setForm({ id: r._id, priceListName: r.priceListName, currency: r.currency, selling: r.selling, buying: r.buying })}
        deletePermission={false}
        viewPermission
        ViewComponent={View}
        actionsWidth={mayChange ? "160px" : null}
        renderExtraActions={mayChange ? (r) => (
          r.enabled ? (
            <CustomAlertDialog
              button={<CustomButton variant="outline" style={small} isDisabled={saving}>Disable</CustomButton>}
              title={`Disable ${r.priceListName}`}
              description={`No line takes a rate from ${r.priceListName} while it is disabled. Its ${r.prices ?? 0} price${r.prices === 1 ? "" : "s"} stay.`}
              confirmFunction={(reason) => setEnabled(r, false, reason)}
              confirmButton="Disable"
              cancelButton="Close"
              moduleName="priceList"
              deactivating
              confirmColorScheme="blue"
            />
          ) : <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => setEnabled(r, true)}>Enable</CustomButton>
        ) : null}
        moduleName="price-lists"
      />

      <Modal isOpen={!!form} onClose={() => setForm(null)}>
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? `Price List ${form.priceListName}` : "New Price List"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={1} spacing={3}>
                <FormControl isRequired>
                  <CustomFormLabel>Price List Name</CustomFormLabel>
                  <Input size="sm" aria-label="Price List Name" value={form.priceListName} placeholder="Pharma contract 2027" onChange={(e) => set("priceListName", e.target.value)} />
                </FormControl>
                <FormControl isRequired>
                  <CustomFormLabel>Currency</CustomFormLabel>
                  <Input size="sm" aria-label="Currency" maxLength={3} value={form.currency} onChange={(e) => set("currency", e.target.value.toUpperCase())} />
                </FormControl>
                <FormControl isRequired>
                  <CustomFormLabel>For</CustomFormLabel>
                  <HStack spacing={6}>
                    <Checkbox size="sm" isChecked={form.selling} onChange={(e) => set("selling", e.target.checked)}>Selling</Checkbox>
                    <Checkbox size="sm" isChecked={form.buying} onChange={(e) => set("buying", e.target.checked)}>Buying</Checkbox>
                  </HStack>
                  <Text fontSize="xs" color="gray.600" mt={1}>Selling: products' prices for clients. Buying: items' prices from suppliers.</Text>
                </FormControl>
              </SimpleGrid>
            </ModalBody>
            <ModalFooter><CustomButton onClick={save} isLoading={saving} style={main} isDisabled={!form.priceListName || (!form.selling && !form.buying)}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
