import { useState } from "react";
import { useUser } from "../../../../Admin/context/UserContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import ActiveInactiveTabs from "../../../../Admin/components/ActiveInactiveTabs";
import SupplierUpdateForm from "./SupplierUpdateForm";
import ActivateRowButton from "../../../../Admin/components/ActivateRowButton";
import { supplierService } from "../../../../api/services";
import { Helmet } from "react-helmet";
import useInventoryEnums from "../../../inventory/hooks/useInventoryEnums";
const serverUrl = import.meta.env.VITE_SERVER_URL;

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
        extraButtons={<ActiveInactiveTabs tab={statusTab} onTab={setStatusTab} testId="supplier-tabs" />}
        columns={[
          {name:"Supplier ID", value:"supplierCode"},
          { name: "Supplier Name", value: "supplierName" },
          {
            name: "Item Type",
            value: (row) => {
              const itemType = row?.itemTypes?.[0];
              return itemType ? labelOf("itemTypes", itemType) || itemType : "-";
            },
          },
          { name: "Supplier Email", value: "email" },
          { name: "Status", value: "status" },
        ]}
        url={`${serverUrl}/supplier/`}
        updateurl={"/supplier/update"}
        createurl={"/supplier/create"}
        deleteurl={`${serverUrl}/supplier`}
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
