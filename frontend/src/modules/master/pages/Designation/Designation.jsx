import { Helmet } from "react-helmet";
import { Button } from "@chakra-ui/react";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { useUser } from "../../../../Admin/context/UserContext";
import { useState } from "react";
import DesignationUpdateForm from "./DesignationUpdateForm";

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

  const preFilters = statusTab === "deleted" ? { status: { $ne: 1 } } : {};

  return (
    <>
      <Helmet>
        <title>Designation | Parthoffset</title>
      </Helmet>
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
          { name: "Name", value: "name" },
          { name: "Status", value: "status" },
          { name: "Created At", value: "createdAt" },
        ]}
        url={`${serverUrl}/designation/`}
        updateurl={"/designation/update"}
        createurl={"/designation/create"}
        deleteurl={`${serverUrl}/designation`}
        deleteMessage={
          "Deleting this designation will cause errors in the backend. Do you want to proceed ? "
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
      />
    </>
  );
}
