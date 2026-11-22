import { useState } from "react";
import { useUser } from "../../../../Admin/context/UserContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import ActiveInactiveTabs from "../../../../Admin/components/ActiveInactiveTabs";
import { Helmet } from "react-helmet";
import VendorUpdateForm from "./VendorUpdateForm";
import ActivateRowButton from "../../../../Admin/components/ActivateRowButton";
import { vendorService } from "../../../../api/services";
const serverUrl = import.meta.env.VITE_SERVER_URL;

export default function Vendor() {
  const { permission } = useUser();
  // A vendor is a supplier of tooling (one master): its rights may come as vendor_* or supplier_*
  const can = (action) => Boolean(permission?.includes(`vendor_${action}`) || permission?.includes(`supplier_${action}`));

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
        <title>Vendor | Parthoffset</title>
      </Helmet>
      <ListingLayout
        moduleName="vendor"
        status={statusTab === "inactive" ? "deleted" : "all"}
        preFilters={preFilters}
        extraButtons={<ActiveInactiveTabs tab={statusTab} onTab={setStatusTab} testId="vendor-tabs" />}
        columns={[
          {name: "Vendor ID", value:"vendorCode"},
          { name: "Vendor Name", value: "vendorName" },
          { name: "Vendor Email", value: (row) => row.email || row.concernPersonEmail || "-" },
          { name: "Machine", value: (row) => row.machineId?.machineName || "-" },
          { name: "Status", value: "status" },
        ]}
        url={`${serverUrl}/vendor/`}
        updateurl={"/vendor/update"}
        createurl={"/vendor/create"}
        deleteurl={`${serverUrl}/vendor`}
        deleteMessage={
          "This vendor will be deactivated and can no longer be chosen on new work. Do you want to proceed?"
        }
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        searchFields={["vendorName", "vendorCode", "gstNo", "email"]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        createPermission={can("create")}
        updatePermission={can("update")}
        deletePermission={can("update") || can("delete")}
        viewPermission={true}
        ViewComponent={VendorUpdateForm}
        hideDeleteCondition={(row) => Number(row.status) !== 1}
        renderExtraActions={(row) =>
          Number(row.status) === 0 && can("update") ? (
            <ActivateRowButton row={row} noun="Vendor" activate={(id) => vendorService.update(id, { status: 1 })} onDone={() => setReload((n) => n + 1)} />
          ) : null
        }
      />
    </>
  );
}
