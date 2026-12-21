import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Badge, HStack, Text, Wrap, WrapItem } from "@chakra-ui/react";
import { StatusTabs } from "../../../manufacturing/components/JobSheetParts";
import { useUser } from "../../../../Admin/context/UserContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import ActiveInactiveTabs from "../../../../Admin/components/ActiveInactiveTabs";
import SupplierUpdateForm from "./SupplierUpdateForm";
import { SUPPLIES } from "./supplies";
import ActivateRowButton from "../../../../Admin/components/ActivateRowButton";
import { supplierService } from "../../../../api/services";
import { Helmet } from "react-helmet";
import useInventoryEnums from "../../../inventory/hooks/useInventoryEnums";

/** What the list shows (owner 2026-12-13: Supplier, Vendor and Job Workers are one screen): every supplier, or one kind */
const ROLE_TABS = {
  all: { label: "All", color: "#275B9B", statuses: [] },
  material: { label: "Material", color: "#3182CE", statuses: [] },
  tooling: { label: "Tooling", color: "#805AD5", statuses: [] },
  job_work: { label: "Job work", color: "#DD6B20", statuses: [] },
};
const suppliesOf = (row) => (row?.roles ?? []).map((r) => SUPPLIES.find((x) => x.key === r)?.label.replace(/ \(.*\)$/, "") ?? r);

export default function Supplier() {
  // The item types' words: the server's (owner 2026-11-22: never typed here)
  const { labelOf } = useInventoryEnums();
  const { permission } = useUser();
  // A vendor is a supplier of tooling (one master): the server gives the create right as vendor_create, so either key opens the page's actions
  const can = (action) => Boolean(permission?.includes(`supplier_${action}`) || permission?.includes(`vendor_${action}`));

  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);
  const [statusTab, setStatusTab] = useState("active");
  // The kind of supplier shown: ?role= (the old Vendor and Job Workers menu entries open their tab)
  const [searchParams, setSearchParams] = useSearchParams();
  const role = ROLE_TABS[searchParams.get("role")] ? searchParams.get("role") : "all";
  const onRole = (r) => setSearchParams((p) => { const next = new URLSearchParams(p); next.set("role", r); return next; }, { replace: true });

  const preFilters = statusTab === "inactive" ? { status: { $ne: 1 } } : {};

  return (
    <>
      <Helmet>
        <title>Supplier | Parthoffset</title>
      </Helmet>
      <ListingLayout
        moduleName="supplier"
        status={statusTab === "inactive" ? "deleted" : "all"}
        preFilters={preFilters}
        extraButtons={(
          <HStack spacing={3} wrap="wrap">
            <StatusTabs tabs={ROLE_TABS} tab={role} onTab={onRole} testId="supplier-role-tabs" />
            <ActiveInactiveTabs tab={statusTab} onTab={setStatusTab} testId="supplier-tabs" />
          </HStack>
        )}
        columns={[
          {name:"Supplier ID", value:"supplierCode"},
          { name: "Supplier Name", value: "supplierName" },
          { name: "Supplies", value: (row) => suppliesOf(row).join(", ") || "-" },
          {
            name: "Item Type",
            value: (row) => {
              const itemType = row?.itemTypes?.[0];
              return itemType ? labelOf("itemTypes", itemType) || itemType : "-";
            },
          },
          { name: "Supplier Email", value: (row) => row.email || row.concernPersonEmail || "-" },
          // A job worker's processes run for us and open Subcontracting Orders (the old Job Workers list's)
          ...(role === "job_work" ? [
            { name: "Processes done for us", value: (row) => ((row.processes ?? []).length ? (
              <Wrap spacing={1}>{row.processes.map((p) => <WrapItem key={p}><Badge fontSize="10px" textTransform="none" variant="subtle" colorScheme="blue">{p}</Badge></WrapItem>)}</Wrap>
            ) : <Text as="span" fontSize="xs" color="fg.subtle">None yet</Text>) },
            { name: "Open orders", value: (row) => (row.openOrders ? <Badge colorScheme="orange" variant="subtle" fontSize="10px">{row.openOrders}</Badge> : "-") },
          ] : []),
          { name: "Status", value: "status" },
        ]}
        url={`/supplier/?role=${role}`}
        updateurl={"/supplier/update"}
        createurl={role === "all" ? "/supplier/create" : `/supplier/create?role=${role}`}
        deleteurl="/supplier"
        deleteMessage={
          "This supplier will be deactivated and can no longer be chosen on new orders. Do you want to proceed?"
        }
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        searchFields={["supplierName", "supplierCode", "gstNo", "email"]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        createPermission={can("create")}
        updatePermission={can("update")}
        deletePermission={can("update") || can("delete")}
        viewPermission={true}
        ViewComponent={SupplierUpdateForm}
        hideDeleteCondition={(row) => Number(row.status) !== 1}
        renderExtraActions={(row) =>
          Number(row.status) === 0 && can("update") ? (
            <ActivateRowButton row={row} noun="Supplier" activate={(id) => supplierService.update(id, { status: 1 })} onDone={() => setReload((n) => n + 1)} />
          ) : null
        }
      />
    </>
  );
}
