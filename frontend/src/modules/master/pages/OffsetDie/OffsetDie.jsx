import { useState } from "react";
import { useUser } from "../../../../Admin/context/UserContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import ActiveInactiveTabs from "../../../../Admin/components/ActiveInactiveTabs";
import ActivateRowButton from "../../../../Admin/components/ActivateRowButton";
import apiClient from "../../../../api/client";
import { Helmet } from "react-helmet";
import OffsetDieUpdateForm from "./OffsetDieUpdateForm";

export default function OffsetDie() {
  const { permission } = useUser();

  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);
  const [statusTab, setStatusTab] = useState("active");

  const preFilters = statusTab === "inactive" ? { status: { $ne: 1 } } : {};
  const mayChange = permission?.includes("offsetDie_update");

  return (
    <>
      <Helmet>
        <title>Offset Die | Parthoffset</title>
      </Helmet>
      <ListingLayout
        moduleName="offsetDie"
        status={statusTab === "inactive" ? "deleted" : "all"}
        preFilters={preFilters}
        extraButtons={<ActiveInactiveTabs tab={statusTab} onTab={setStatusTab} testId="offset-die-tabs" />}
        columns={[
          { name: "Client Name", value: ["clientName", "clientName"] },
          { name: "Vendor Name", value: ["vendorName", "vendorName"] },
          { name: "Tool Code", value: "toolCode" },
          { name: "Tool Name", value: "toolName" },
          { name: "Status", value: "status" },
        ]}
        url="/offset-die/?join=clientName,vendorName"
        updateurl={"/offset-die/update"}
        createurl={"/offset-die/create"}
        deleteurl="/offset-die"
        deleteMessage={
          "This offset die will be deactivated and can no longer be chosen on new jobs. Do you want to proceed?"
        }
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        searchFields={["toolCode", "toolName", "clientName.clientName", "vendorName.vendorName"]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        createPermission={permission?.includes("offsetDie_create")}
        updatePermission={permission?.includes("offsetDie_update")}
        deletePermission={permission?.includes("offsetDie_delete")}
        viewPermission={true}
        ViewComponent={OffsetDieUpdateForm}
        hideDeleteCondition={(row) => Number(row.status) !== 1}
        renderExtraActions={(row) =>
          Number(row.status) !== 1 && mayChange ? (
            <ActivateRowButton row={row} noun="Offset Die" activate={(id) => apiClient.put(`/offset-die/${id}`, { status: 1 })} onDone={() => setReload((n) => n + 1)} />
          ) : null
        }
      />
    </>
  );
}
