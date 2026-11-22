import { Helmet } from "react-helmet";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import ActiveInactiveTabs from "../../../../Admin/components/ActiveInactiveTabs";
import { useUser } from "../../../../Admin/context/UserContext";
import { useState } from "react";
import DepartmentUpdateForm from "./DepartmentUpdateForm";
import ActivateRowButton from "../../../../Admin/components/ActivateRowButton";
import { departmentService } from "../../../../api/services";

const serverUrl = import.meta.env.VITE_SERVER_URL;

export default function Department() {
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
        <title>Department | Parthoffset</title>
      </Helmet>
      <ListingLayout
        moduleName="department"
        status={statusTab === "inactive" ? "deleted" : "all"}
        preFilters={preFilters}
        extraButtons={<ActiveInactiveTabs tab={statusTab} onTab={setStatusTab} testId="department-tabs" />}
        columns={[
          { name: "Name", value: "name" },
          { name: "Status", value: "status" },
          { name: "Created At", value: "createdAt" },
        ]}
        url={`${serverUrl}/department/`}
        updateurl={"/department/update"}
        createurl={"/department/create"}
        deleteurl={`${serverUrl}/department`}
        deleteMessage={
          "This department will be deactivated and can no longer be chosen for a user. Do you want to proceed?"
        }
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        searchFields={["name"]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        createPermission={permission?.includes("department_create")}
        updatePermission={permission?.includes("department_update")}
        deletePermission={permission?.includes("department_delete")}
        viewPermission={true}
        ViewComponent={DepartmentUpdateForm}
        hideDeleteCondition={(row) => Number(row.status) !== 1}
        renderExtraActions={(row) =>
          Number(row.status) === 0 && permission?.includes("department_update") ? (
            <ActivateRowButton row={row} noun="Department" activate={(id) => departmentService.update(id, { status: 1 })} onDone={() => setReload((n) => n + 1)} />
          ) : null
        }
      />
    </>
  );
}
