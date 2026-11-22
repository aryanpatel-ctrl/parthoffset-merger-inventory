import { Helmet } from "react-helmet";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import ActiveInactiveTabs from "../../../../Admin/components/ActiveInactiveTabs";
import { useUser } from "../../../../Admin/context/UserContext";
import { useState } from "react";
import DesignationUpdateForm from "./DesignationUpdateForm";
import ActivateRowButton from "../../../../Admin/components/ActivateRowButton";
import { designationService } from "../../../../api/services";

const serverUrl = import.meta.env.VITE_SERVER_URL;

export default function Designation() {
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
        <title>Designation | Parthoffset</title>
      </Helmet>
      <ListingLayout
        moduleName="designation"
        status={statusTab === "inactive" ? "deleted" : "all"}
        preFilters={preFilters}
        extraButtons={<ActiveInactiveTabs tab={statusTab} onTab={setStatusTab} testId="designation-tabs" />}
        columns={[
          { name: "Name", value: "name" },
          { name: "Status", value: "status" },
          { name: "Created At", value: "createdAt" },
        ]}
        url={`${serverUrl}/designation/`}
        updateurl={"/designation/update"}
        createurl={"/designation/create"}
        deleteurl={`${serverUrl}/designation`}
        deleteMessage={
          "This designation will be deactivated and can no longer be chosen for a user. Do you want to proceed?"
        }
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        searchFields={["name"]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        createPermission={permission?.includes("designation_create")}
        updatePermission={permission?.includes("designation_update")}
        deletePermission={permission?.includes("designation_delete")}
        viewPermission={true}
        ViewComponent={DesignationUpdateForm}
        hideDeleteCondition={(row) => Number(row.status) !== 1}
        renderExtraActions={(row) =>
          Number(row.status) === 0 && permission?.includes("designation_update") ? (
            <ActivateRowButton row={row} noun="Designation" activate={(id) => designationService.update(id, { status: 1 })} onDone={() => setReload((n) => n + 1)} />
          ) : null
        }
      />
    </>
  );
}
