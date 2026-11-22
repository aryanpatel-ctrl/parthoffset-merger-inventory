import { Helmet } from "react-helmet";
import ActivateRowButton from "../../../../Admin/components/ActivateRowButton";
import { userService } from "../../../../api/services";
import { useUser } from "../../../../Admin/context/UserContext";
import { useState } from "react";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import ActiveInactiveTabs from "../../../../Admin/components/ActiveInactiveTabs";
import UserUpdateForm from "./UserUpdateForm";
import DirectLoginButton from "./DirectLoginButton";
import { useMultipleDropdowns } from "../../../../hooks/useDropdownData";

const serverUrl = import.meta.env.VITE_SERVER_URL;

export default function User() {
  const { permission } = useUser();

  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);
  const [statusTab, setStatusTab] = useState("active");

  const preFilters = statusTab === "inactive" ? { status: { $ne: 1 } } : {};

  // Fetch all roles to resolve role IDs to names
  const { data: dropdownData = {} } = useMultipleDropdowns({
    roles: { endpoint: "/role", params: { status: "all", limit: 500 } },
  });
  const allRoles = dropdownData.roles || [];

  // Function to get role name from role ID or role object
  const getRoleName = (userRoles) => {
    if (!userRoles || userRoles.length === 0) return "-";
    
    // For each role in userRoles, get the name
    const roleNames = userRoles.map((role) => {
      const roleId = typeof role === "object" ? role._id : role;
      const match = allRoles.find(r => String(r._id) === String(roleId));
      return match?.roleName || "-";
    }).filter(name => name !== "-");
    
    return roleNames.length > 0 ? roleNames.join(", ") : "-";
  };

  const renderRowActions = (row) => (
    <>
      {Number(row.status) === 0 && permission?.includes("user_update") && (
        <ActivateRowButton row={row} noun="User" activate={(id) => userService.updateStatus(id, 1)} onDone={() => setReload((n) => n + 1)} />
      )}
      <DirectLoginButton targetUser={row} />
    </>
  );

  return (
    <>

    {/* user */}
      <Helmet>
        <title>User | Parthoffset</title>
      </Helmet>
      <ListingLayout
        moduleName="user"
        status={statusTab === "inactive" ? "deleted" : "all"}
        preFilters={preFilters}
        extraButtons={<ActiveInactiveTabs tab={statusTab} onTab={setStatusTab} testId="user-tabs" />}
        columns={[
          { name: "Name", value: "name" },
          { name: "Username", value: "userName" },
          { 
            name: "Roles", 
            render: (row) => getRoleName(row.roles),
            // Keep value for sorting/searching if needed
            value: ["roles", "roleName"] 
          },
          { name: "Status", value: "status" },
          { name: "Created At", value: "createdAt" },
        ]}
        url={`${serverUrl}/user/?join=roles`}
        updateurl={"/user/update"}
        createurl={"/user/create"}
        deleteurl={`${serverUrl}/user`}
        deleteMessage={
          "This user will be deactivated and can no longer sign in. Do you want to proceed?"
        }
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        searchFields={["name", "userName", "roles.roleName"]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        createPermission={permission?.includes("user_create")}
        updatePermission={permission?.includes("user_update")}
        deletePermission={permission?.includes("user_delete")}
        viewPermission={true}
        ViewComponent={UserUpdateForm}
        hideDeleteCondition={(row) => Number(row.status) !== 1}
        renderExtraActions={renderRowActions}
      />
    </>
  );
}