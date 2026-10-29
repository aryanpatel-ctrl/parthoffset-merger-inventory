import { Helmet } from "react-helmet";
import { Button } from "@chakra-ui/react";
import { useUser } from "../../../../Admin/context/UserContext";
import { useState } from "react";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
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

  const preFilters = statusTab === "deleted" ? { status: { $ne: 1 } } : {};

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

  return (
    <>

    {/* user */}
      <Helmet>
        <title>User | Parthoffset</title>
      </Helmet>
      <ListingLayout
        moduleName="user"
        status={statusTab === "deleted" ? "deleted" : "all"}
        preFilters={preFilters}
        extraButtons={
          <Button
            size="xs"
            variant={statusTab === "deleted" ? "solid" : "ghost"}
            bg={statusTab === "deleted" ? "#E53E3E" : "gray.50"}
            color={statusTab === "deleted" ? "white" : "gray.600"}
            border="1px solid"
            borderColor={statusTab === "deleted" ? "#E53E3E" : "#4C585B"}
            onClick={() => setStatusTab(statusTab === "deleted" ? "active" : "deleted")}
            _hover={{ bg: statusTab === "deleted" ? "#C53030" : "gray.100" }}
            fontWeight="700"
            px={3}
            h="22px"
            fontSize="11px"
          >
            Deleted
          </Button>
        }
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
          "Deleting this user will cause errors in the backend. Do you want to proceed ? "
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
        renderExtraActions={(row) => <DirectLoginButton targetUser={row} />}
      />
    </>
  );
}