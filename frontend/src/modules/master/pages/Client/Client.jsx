import { useState } from "react";
import { Button } from "@chakra-ui/react";
import { useUser } from "../../../../Admin/context/UserContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import PageHeader from "../../../../Admin/components/PageHeader";
import { Helmet } from "react-helmet";
import ClientUpdateForm from "./ClientUpdateForm";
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

  const preFilters = statusTab === "deleted" ? { status: { $ne: 1 } } : {};

  return (
    <>
      <Helmet>
        <title>Client | Parthoffset</title>
      </Helmet>
      {/* <PageHeader title="Permissions" subtitle="" pageTitle="Permissions" /> */}
      <ListingLayout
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
          "Deleting this client will cause errors in the backend. Do you want to proceed ? "
        }
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        searchFields={["clientCode", "clientName", "email"]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        createPermission={permission?.includes("client_create")}
        updatePermission={permission?.includes("client_update")}
        deletePermission={permission?.includes("client_delete")}
        viewPermission={true}
        ViewComponent={ClientUpdateForm}
      />
    </>
  );
}
