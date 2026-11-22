import { useState } from "react";
import { useUser } from "../../../../Admin/context/UserContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import ActiveInactiveTabs from "../../../../Admin/components/ActiveInactiveTabs";
import { Helmet } from "react-helmet";
import ClientUpdateForm from "./ClientUpdateForm";
import ActivateRowButton from "../../../../Admin/components/ActivateRowButton";
import { clientService } from "../../../../api/services";
const serverUrl = import.meta.env.VITE_SERVER_URL;

export default function Client() {
  const { permission } = useUser();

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
        <title>Client | Parthoffset</title>
      </Helmet>
      <ListingLayout
        moduleName="client"
        status={statusTab === "inactive" ? "deleted" : "all"}
        preFilters={preFilters}
        extraButtons={<ActiveInactiveTabs tab={statusTab} onTab={setStatusTab} testId="client-tabs" />}
        columns={[
          { name: "Client ID", value: "clientCode" },
          { name: "Client Name", value: "clientName" },
          { name: "Client Email", value: "email" },
          { name: "Status", value: "status" },
        ]}
        url={`${serverUrl}/client/`}
        updateurl={"/client/update"}
        createurl={"/client/create"}
        deleteurl={`${serverUrl}/client`}
        deleteMessage={
          "This client will be deactivated and can no longer be chosen on new orders. Do you want to proceed?"
        }
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        searchFields={["clientCode", "clientName", "email", "gstNo"]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        createPermission={permission?.includes("client_create")}
        updatePermission={permission?.includes("client_update")}
        deletePermission={permission?.includes("client_update")}
        viewPermission={true}
        ViewComponent={ClientUpdateForm}
        hideDeleteCondition={(row) => Number(row.status) !== 1}
        renderExtraActions={(row) =>
          Number(row.status) === 0 && permission?.includes("client_update") ? (
            <ActivateRowButton row={row} noun="Client" activate={(id) => clientService.update(id, { status: 1 })} onDone={() => setReload((n) => n + 1)} />
          ) : null
        }
      />
    </>
  );
}
