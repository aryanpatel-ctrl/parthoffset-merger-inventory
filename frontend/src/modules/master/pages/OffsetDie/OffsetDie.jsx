import { useState } from "react";
import { Button } from "@chakra-ui/react";
import { useUser } from "../../../../Admin/context/UserContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import PageHeader from "../../../../Admin/components/PageHeader";
import { Helmet } from "react-helmet";
import OffsetDieUpdateForm from "./OffsetDieUpdateForm";
const serverUrl = import.meta.env.VITE_SERVER_URL;

export default function OffsetDie() {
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
        <title>Offset Die | Parthoffset</title>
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
          { name: "Client Name", value: ["clientName", "clientName"] },
          { name: "Vendor Name", value: ["vendorName", "vendorName"] },
          { name: "Tool Code", value: "toolCode" },
          { name: "Tool Name", value: "toolName" },
          { name: "Status", value: "status" },
        ]}
        url={`${serverUrl}/offset-die/?join=clientName,vendorName`}
        updateurl={"/offset-die/update"}
        createurl={"/offset-die/create"}
        deleteurl={`${serverUrl}/offset-die`}
        deleteMessage={
          "Deleting this Offset Die will cause errors in the backend. Do you want to proceed ? "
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
      />
    </>
  );
}
