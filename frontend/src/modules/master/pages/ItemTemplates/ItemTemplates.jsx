import { useState } from "react";
import { Helmet } from "react-helmet";
import { Link as RouterLink, useNavigate } from "react-router-dom";
import { FormControl, FormErrorMessage, Input, Link, Select, SimpleGrid, Text } from "@chakra-ui/react";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { CustomFormLabel } from "../../../../shared/components/forms";
import ErpDialog from "../../../../shared/erp/ErpDialog";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import { StatusBadge, StatusTabs } from "../../../manufacturing/components/JobSheetParts";
import useAttributeValues from "./useAttributeValues";

const PATH = "/inventory/item-templates";
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["active", "inactive"] },
  active: { label: "Active", color: "#1BC5BD", statuses: ["active"] },
  inactive: { label: "Inactive", color: "#4A5568", statuses: ["inactive"] },
};
const STATUS_OF_TAB = { all: "all", active: "1", inactive: "0" };
const stateOf = (r) => (r.status === 1 ? "active" : "inactive");

/** ERPNext's New Item with Has Variants: a paper family (quality × GSM × mill); its sizes are its variants */
function NewTemplateDialog({ isOpen, onClose }) {
  const navigate = useNavigate();
  const { showSuccess, showError } = useCustomToast();
  const qualities = useAttributeValues("quality");
  const mills = useAttributeValues("mill");
  const [v, setV] = useState({ paperQuality: "", gsm: "", paperMill: "" });
  const [busy, setBusy] = useState(false);
  const gsmOk = Number.isInteger(Number(v.gsm)) && Number(v.gsm) >= 1 && Number(v.gsm) <= 2000;
  const problems = [!v.paperQuality && "Choose the paper quality", !gsmOk && "GSM is a whole number from 1 to 2000"].filter(Boolean);
  const save = async () => {
    setBusy(true);
    try {
      const res = await apiClient.post(PATH, { paperQuality: v.paperQuality, gsm: Number(v.gsm), paperMill: v.paperMill || null });
      showSuccess("Template added", `${res?.data?.name ?? "The template"} is ready: add its sizes with Create Variants`);
      onClose();
      if (res?.data?._id) navigate(`/admin/item-templates/${res.data._id}`);
    } catch (err) {
      showError("Not added", err.response?.data?.message || err.message || "Could not add the template");
    } finally {
      setBusy(false);
    }
  };
  return (
    <ErpDialog isOpen={isOpen} onClose={onClose} title="New Template" prompt="A paper family: its quality, GSM and mill. Each sheet size is a variant of it, made with Create Variants."
      problems={problems} onSave={save} busy={busy} saveLabel="Add" testId="new-template">
      {(tried) => (
        <SimpleGrid columns={1} spacing={3}>
          <FormControl isRequired isInvalid={tried && !v.paperQuality}>
            <CustomFormLabel>Paper Quality</CustomFormLabel>
            <Select size="sm" aria-label="Paper Quality" value={v.paperQuality} onChange={(e) => setV((x) => ({ ...x, paperQuality: e.target.value }))}>
              <option value="">Choose the quality</option>
              {qualities.map((o) => <option key={o._id} value={o._id}>{o.attributeValue}</option>)}
            </Select>
            <FormErrorMessage>Choose the paper quality</FormErrorMessage>
          </FormControl>
          <FormControl isRequired isInvalid={tried && !gsmOk}>
            <CustomFormLabel>GSM</CustomFormLabel>
            <Input size="sm" type="number" aria-label="GSM" value={v.gsm} onChange={(e) => setV((x) => ({ ...x, gsm: e.target.value }))} />
            <FormErrorMessage>GSM is a whole number from 1 to 2000</FormErrorMessage>
          </FormControl>
          <FormControl>
            <CustomFormLabel>Paper Mill</CustomFormLabel>
            <Select size="sm" aria-label="Paper Mill" value={v.paperMill} onChange={(e) => setV((x) => ({ ...x, paperMill: e.target.value }))}>
              <option value="">No mill</option>
              {mills.map((o) => <option key={o._id} value={o._id}>{o.attributeValue}</option>)}
            </Select>
          </FormControl>
          <Text fontSize="xs" color="gray.600">A value not on the list is added in Master › Item Attribute.</Text>
        </SimpleGrid>
      )}
    </ErpDialog>
  );
}

/**
 * Master › Item Templates (ERPNext: the Item list filtered by Has Variants; report 2026-12-01): the paper families, each a
 * template whose variants are its sheet sizes. A template is never bought, stocked or put on a line; its page lists its
 * variants with their stock and makes new ones (Create Variants). Rights: the item master's
 */
export default function ItemTemplates() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("active");
  const [adding, setAdding] = useState(false);
  return (
    <>
      <Helmet><title>Item Templates | Parthoffset</title></Helmet>
      <ListingLayout
        url={PATH}
        jobSheetStyle
        searchFields={["name", "code"]}
        preFilters={{ templateStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status={STATUS_OF_TAB[tab]}
        columns={[
          { name: "Item Code", value: "code", render: (r) => <Link as={RouterLink} to={`/admin/item-templates/${r._id}`} color="blue.600" fontWeight="semibold">{r.code}</Link> },
          { name: "Item Name", value: "name", render: (r) => r.name },
          { name: "Variants", value: "variants", render: (r) => r.variants ?? 0 },
          { name: "Status", value: "status", render: (r) => <StatusBadge tabs={TABS} status={stateOf(r)} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="item-template-tabs" />}
        createPermission={hasPermission("paper_create")}
        onCreateClick={() => setAdding(true)}
        updatePermission={hasPermission("paper_read")}
        onEditClick={(r) => navigate(`/admin/item-templates/${r._id}`)}
        deletePermission={false}
        moduleName="item-templates"
      />
      <NewTemplateDialog isOpen={adding} onClose={() => setAdding(false)} />
    </>
  );
}
